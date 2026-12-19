import type { Thread } from "@rakazo/contracts/soulmate-client";
import { beijingTime } from "./detail-values";
import type { Details, Field } from "./details";
import { uploadBytes } from "./transport";

const labels = {
  idFront: "身份证人像面",
  idBack: "身份证国徽面",
  qualification: "经纪人资格证",
  license: "营业执照",
  authorization: "机构接单授权书",
};
type Slot = keyof typeof labels;
const slots = (organization: boolean): Slot[] =>
  organization
    ? ["idFront", "idBack", "qualification", "license", "authorization"]
    : ["idFront", "idBack", "qualification"];
type Photo = { path: string; size: number; mime: string };

// Kept only in the active form's sensitive fields. No client-side asset or
// upload is created until the applicant confirms the submission.
export async function chooseBrokerDocument(): Promise<string> {
  try {
    const { tempFiles } = await wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["camera", "album"],
      sizeType: ["original"],
    });
    const file = tempFiles[0];
    if (!file) return "";
    if (!file.size || file.size > 10485760) throw Error("请使用 10 MB 以内的照片。");
    const { type } = await wx.getImageInfo({ src: file.tempFilePath });
    const mime = type === "png" ? "image/png" : ["jpg", "jpeg"].includes(type) ? "image/jpeg" : "";
    if (!mime) throw Error("请选择 JPG 或 PNG 照片。");
    return JSON.stringify({ path: file.tempFilePath, size: file.size, mime });
  } catch (e) {
    if ((e as { errMsg?: string })?.errMsg?.includes("cancel")) return "";
    if (e instanceof Error && e.message.startsWith("请")) throw e;
    throw Error("照片读取失败，请重新选择。");
  }
}
function checkText(value: string, limit: number, required = true) {
  if ((required && !value) || value.length > limit) throw Error("请核对必填内容和文字长度。");
  if (/\d{9}/.test(value.normalize("NFKC").replace(/[\s-]/g, "")))
    throw Error("请勿填写证件号码或联系方式。");
}
export function renderBrokerIntake(view: Details, changed: (state: Thread) => void) {
  const thread = view.thread;
  if (thread?.assistant.role !== "broker") return;
  const { broker, brokerDraft: draft } = thread.business;
  if (broker && broker.status !== "returned") return;
  const seed = view.brokerSeed;
  const fields: Field[] = [
    {
      key: "kind",
      label: "入驻类型",
      value: draft?.kind === "organization" ? "organization" : "personal",
      required: true,
      options: [
        { value: "personal", label: "个人" },
        { value: "organization", label: "机构" },
      ],
    },
    {
      key: "name",
      label: "本人姓名",
      value: seed?.name?.trim() || draft?.name || broker?.name,
      required: true,
    },
    {
      key: "city",
      label: "服务城市",
      value: seed?.city?.trim() || draft?.city || broker?.city,
      required: true,
    },
    {
      key: "area",
      label: "服务区域（可填多个）",
      value: seed?.area?.trim() || draft?.area,
      required: true,
    },
    {
      key: "organization",
      label: "所属机构（个人选填）",
      value: seed?.organization?.trim() || draft?.organization || broker?.organization,
    },
    ...slots(true).map(
      (slot): Field => ({
        key: slot,
        label: labels[slot],
        type: "brokerDocument",
        required: true,
        sensitive: true,
        when:
          slot === "license" || slot === "authorization"
            ? { key: "kind", value: "organization" }
            : undefined,
      }),
    ),
  ];
  const assistantId = thread.assistant.id;
  let submitted = false;
  // A transport retry can reuse the exact submission, without uploading the
  // applicant's photos again or creating a second set of originals.
  const uploaded = new Map<Slot, { selection: string; id: string; until: number }>();
  const key = view.button(
    broker ? "补正并重新提交" : "提交服务资料",
    async (values) => {
      if (!submitted) {
        const { kind, name, city, area, organization = "" } = values;
        if (!["personal", "organization"].includes(kind)) throw Error("请选择入驻类型。");
        const institution = kind === "organization";
        if (institution && !organization.trim()) throw Error("请填写所属机构。");
        checkText(name?.trim(), 30);
        checkText(city?.trim(), 30);
        checkText(area?.trim(), 120);
        checkText(organization, 80, false);
        const photos = slots(institution).map((slot) => {
          if (!values[slot]) throw Error(`请选择${labels[slot]}照片。`);
          const photo = JSON.parse(values[slot]) as Photo;
          if (!photo.path || !photo.size || !["image/jpeg", "image/png"].includes(photo.mime))
            throw Error("请重新选择证件照片。");
          return { slot, photo };
        });
        const documents: Partial<Record<Slot, string>> = {};
        for (const { slot, photo } of photos) {
          const cached = uploaded.get(slot);
          if (cached && cached.selection === values[slot] && cached.until > Date.now()) {
            documents[slot] = cached.id;
            continue;
          }
          const { id, url } = await view.client.call<{ id: string; url: string }>("brokerIntake", {
            action: "intent",
            assistantId,
            slot,
            mime: photo.mime,
            size: photo.size,
          });
          if (!id || !/^https:\/\//.test(url)) throw Error("未取得上传授权，请稍后重试。");
          await uploadBytes(url, photo);
          documents[slot] = id;
          uploaded.set(slot, { selection: values[slot], id, until: Date.now() + 25 * 60 * 1000 });
        }
        await view.client.call("brokerIntake", {
          action: "submit",
          assistantId,
          kind,
          name,
          city,
          area,
          organization,
          agreed: true,
          documents,
        });
        submitted = true;
        uploaded.clear();
      }
      const state = await view.client.call<Thread>("state", { assistantId });
      changed(state);
    },
    fields,
    "我同意服务约定，确认资料真实，并授权审核人员仅用于入驻核验。",
  );
  const action = view.actions.get(key)!;
  action.submitLabel = broker ? "重新提交审核" : "提交审核";
  action.formId = "broker-application";
}

interface Review {
  applicationId: string;
  kind: "personal" | "organization";
  name: string;
  city: string;
  area: string;
  organization: string;
  submittedAt: string;
}
const queues = new WeakMap<Details, Review[]>();
export async function loadBrokerReviews(view: Details) {
  queues.delete(view);
  queues.set(view, await view.client.call<Review[]>("brokerIntake", { action: "queue" }));
}
export function renderBrokerReviews(view: Details) {
  view.title = "经纪人入驻审核";
  const reviews = queues.get(view);
  if (!reviews?.length) view.text("暂无待审核的入驻申请。");
  for (const item of reviews || []) {
    const { applicationId, name, city, area, organization, submittedAt } = item;
    const institution = item.kind === "organization";
    const actions: { key: string; label: string; destructive?: boolean }[] = slots(institution).map(
      (slot) => {
        const label = labels[slot];
        const key = view.command(label, async () => {
          const { url } = await view.client.call<{ url: string }>("brokerIntake", {
            action: "preview",
            applicationId,
            slot,
          });
          if (!/^https:\/\//.test(url)) throw Error("照片暂时无法打开。");
          await wx.previewImage({ urls: [url], current: url, showmenu: false });
        });
        return { label, key };
      },
    );
    for (const approve of [false, true]) {
      const label = approve ? "通过" : "退回补正";
      let decided = false;
      const key = view.command(
        `${label} · ${name}`,
        async (values) => {
          if (!decided) {
            const reason = approve ? "" : (values.reason || "").trim();
            checkText(reason, 200, !approve);
            await view.client.call("brokerIntake", {
              action: "decide",
              applicationId,
              approve,
              reason,
            });
            decided = true;
          }
          await loadBrokerReviews(view);
        },
        approve
          ? []
          : [
              {
                key: "reason",
                type: "textarea",
                label: "补正原因",
                sensitive: true,
                required: true,
              },
            ],
        approve ? "我已核对全部材料，确认开通经纪服务。" : undefined,
      );
      const action = view.actions.get(key)!;
      action.formId = "broker-review";
      action.submitLabel = label;
      actions.push({ key, label, destructive: !approve });
    }
    view.rows.push({
      kind: "record",
      key: `review-${view.rows.length}`,
      label: name,
      caption: `${institution ? "机构" : "个人"} · ${beijingTime(submittedAt)}`,
      body: [city, area, organization].filter(Boolean).join(" · "),
      actions,
    });
  }
}
