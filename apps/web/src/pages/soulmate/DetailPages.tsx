import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { SellerHome } from "@rakazo/contracts/soulmate-client";
import {
  COMMUNITY_CHARTER,
  formatPaymentDeadline,
  homeSummary,
  submitHome,
} from "@rakazo/contracts/soulmate-client";
import { Button, Dialog, DialogContent, DialogTitle, Input, Textarea } from "@rakazo/ui-web";
import {
  Bell,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  LoaderCircle,
  LogOut,
  Palette,
  Plug,
  Plus,
  Share2,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { downloadArtifactBytes } from "../../lib/pages/artifact-open";
import { cloudClient as client } from "./client";
import { DetailContent } from "./DetailContent";
import { SavedForm } from "./DetailForms";
import { Facts } from "./Facts";
import type { Bootstrap, Journey, Listing, Thread } from "./types";
import type { CloudClient } from "./use-cloud-action";
import { useCloudAction } from "./use-cloud-action";

export interface Panel {
  kind: string;
  id?: string;
}
interface Props {
  panel: Panel | null;
  close: () => void;
  open: (value: Panel) => void;
  thread?: Thread;
  boot: Bootstrap;
  updateThread: (value: Thread) => void;
  updateBoot: (value: Bootstrap) => void;
  onError: (message: string) => void;
}
export interface CatalogItem {
  key: string;
  title: string;
  name?: string;
  city?: string;
  district?: string;
  kind?: string;
  price_min_wan?: number;
  price_max_wan?: number;
  area_min_sqm?: number;
  area_max_sqm?: number;
  bedrooms?: number;
  source_as_of?: string;
  notice?: string;
  cover_url?: string;
  media?: { url?: string; caption?: string }[];
  source?: { url?: string };
  facts?: string;
}
export interface Field {
  key: string;
  label: string;
  type?: string;
  value?: string;
  options?: { value: string; label: string }[];
  required?: boolean;
  when?: { key: string; value: string };
}
export interface ActionForm {
  key: string;
  title: string;
  fields: Field[];
  consent?: string;
  submit: (values: Record<string, string>, client: CloudClient) => Promise<void>;
}
const textValue = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function DetailPages(props: Props) {
  const { t } = useLingui();
  const { panel, close, thread, boot, updateThread, updateBoot } = props;
  const [stack, setStack] = useState<Panel[]>([]),
    [form, setForm] = useState<ActionForm | null>(null);
  const [isReading, setIsReading] = useState(false),
    [error, setError] = useState(""),
    [sharing, setSharing] = useState(false),
    [copied, setCopied] = useState(false);
  const [catalog, setCatalog] = useState<{
      list: CatalogItem[];
      notice?: string;
      total?: number;
    } | null>(null),
    [detail, setDetail] = useState<CatalogItem | null>(null);
  const [listings, setListings] = useState<Listing[]>([]),
    [selection, setSelection] = useState<string[]>([]);
  const [board, setBoard] = useState<
    { id: string; demand_id: string; revision: number; summary: Record<string, string> }[]
  >([]);
  const drafts = useRef<Record<string, Record<string, string>>>({});
  const drag = useRef<number | null>(null);
  const [offset, setOffset] = useState(0);
  const current = stack.at(-1) || panel;
  const key = current
    ? `${thread?.assistant.id || "account"}:${current.kind}:${current.id || ""}`
    : "";
  useEffect(() => {
    setStack([]);
    setForm(null);
    setError("");
    setSharing(false);
  }, [panel?.kind, panel?.id, thread?.assistant.id]);
  const open = (value: Panel) => {
    setStack((all) => [...all, value]);
    setForm(null);
    setSharing(false);
    setError("");
  };
  const back = () => {
    if (form) {
      setForm(null);
      return;
    }
    setStack((all) => all.slice(0, -1));
    setSharing(false);
    setError("");
  };
  const save = useCloudAction(`details:${key}:${form?.key || ""}`, setError);
  const busy = isReading || save.pending;
  const demand = thread?.business.demand;
  const criteria =
    thread?.assistant.buyer_changes?.id && thread.assistant.buyer_changes.id === demand?.id
      ? thread.assistant.buyer_changes.fields
      : demand?.fields;
  const c = thread?.journeys.cases.find((item) => item.id === current?.id);
  const role = thread?.assistant.role;
  const title = current
    ? {
        my: t`我的`,
        credit: t`我的信用分与社区公约`,
        memories: t`我的记忆`,
        connections: t`连接`,
        appearance: t`外观`,
        notifications: t`通知`,
        progress: t`安家事项`,
        demand: t`找房条件`,
        properties: t`匹配房源`,
        listing: detail?.title || t`房源详情`,
        compare: t`房源对比`,
        mortgage: t`房贷试算`,
        seller: t`我的房屋`,
        broker: t`经纪服务`,
        case: c?.title || t`事项详情`,
      }[current.kind] || t`详情`
    : "";
  const business = async (
    client: CloudClient,
    channel: string,
    action: string,
    input: Record<string, unknown>,
    label: string,
  ) => {
    if (!thread) throw Error(t`请先选择一位AI助理。`);
    const result = await client.call<{ state: Thread; result: unknown }>("business", {
      assistantId: thread.assistant.id,
      channel,
      action,
      input,
      label,
    });
    updateThread(result.state);
    close();
    return result.result;
  };
  const read = async <T,>(channel: string, action: string, input: Record<string, unknown> = {}) => {
    if (!thread) throw Error(t`请先选择一位AI助理。`);
    return (
      await client.call<{ result: T }>("businessRead", {
        assistantId: thread.assistant.id,
        channel,
        action,
        input,
      })
    ).result;
  };
  const run = save.run;
  useEffect(() => {
    if (!current || !thread) return;
    let live = true;
    if (current.kind === "properties") {
      setCatalog(null);
      setListings([]);
      const city = criteria?.city || thread.assistant.facts.city;
      if (!city) {
        setIsReading(false);
        return;
      }
      setIsReading(true);
      setError("");
      Promise.all([
        read<{ list: CatalogItem[]; notice?: string; total?: number }>("catalog", "catalogSearch", {
          ...(demand ? { demand: demand.id } : {}),
          city,
          district: criteria?.area || "",
          limit: 30,
        }),
        read<{ list: Listing[] }>("business", "listings", {
          ...(demand ? { demand: demand.id } : {}),
          city,
          district: criteria?.area || "",
        }),
      ])
        .then(([a, b]) => {
          if (live) {
            setCatalog(a);
            setListings(b.list);
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        })
        .finally(() => {
          if (live) setIsReading(false);
        });
    } else if (current.kind === "listing" && current.id && !current.id.startsWith("published:")) {
      setDetail(null);
      setIsReading(true);
      setError("");
      void read<CatalogItem>("catalog", "catalogDetail", {
        key: current.id,
        ...(demand ? { demand: demand.id } : {}),
      })
        .then((value) => {
          if (live) setDetail(value);
        })
        .catch((e) => {
          if (live) setError(e.message);
        })
        .finally(() => {
          if (live) setIsReading(false);
        });
    } else if (current.kind === "broker" && thread.business.broker?.status === "approved") {
      setIsReading(true);
      void read<typeof board>("business", "board")
        .then((value) => {
          if (live) setBoard(value);
        })
        .catch((e) => {
          if (live) setError(e.message);
        })
        .finally(() => {
          if (live) setIsReading(false);
        });
    }
    return () => {
      live = false;
    };
  }, [key, demand?.revision, criteria?.city, criteria?.area, thread?.business.broker?.status]);
  const confirm = (
    name: string,
    action: string,
    data: Record<string, unknown>,
    consent?: string,
    fields: Field[] = [],
  ) => {
    if (!c) return;
    const caseId = c.id,
      revision = c.revision;
    setForm({
      key: `case:${caseId}:${action}`,
      title: name,
      fields,
      consent,
      submit: async (values, client) => {
        const payload: Record<string, unknown> = { ...data, ...values };
        if (typeof payload.time === "string" && payload.time)
          payload.time = new Date(`${payload.time}+08:00`).toISOString();
        if (action === "close") {
          if (!payload.reason && typeof payload.text === "string") payload.reason = payload.text;
          if (payload.mutual_release === "true") payload.mutual_release = true;
          else if (payload.mutual_release === "false") payload.mutual_release = false;
        }
        for (const k of ["price", "fee", "version", "appointment_revision", "terms_version"])
          if (payload[k] !== undefined && payload[k] !== "") payload[k] = Number(payload[k]);
        await business(client, "journey", action, { case: caseId, revision, data: payload }, name);
        setForm(null);
      },
    });
  };
  const savedShare = () => {
    if (!current) return "";
    if (current.kind === "demand" && demand)
      return `${t`找房条件`}\n${Object.entries(demand.fields)
        .filter(([, v]) => v)
        .map(
          ([k, v]) =>
            `${({ budget: t`预算`, rooms: t`户型`, commute: t`通勤`, area: t`区域` })[k] || t`条件`}：${v}`,
        )
        .join("\n")}`;
    if (current.kind === "listing" && detail)
      return `${detail.title}\n${[detail.city, detail.district, detail.bedrooms ? t`${detail.bedrooms}居` : t`户型待核实`].filter(Boolean).join("\n")}\n${detail.price_min_wan ? t`参考总价 ${detail.price_min_wan} 万元起` : t`价格待核实`}\n${t`参考资料，具体信息需核实。`}`;
    if (current.kind === "case" && c)
      return `${c.title}\n${t`参考总价`}：${c.price_wan} ${t`万元`}\n${t`事项进展`}：${status(c.status)}\n${t`仅包含本次已保存的事项概览。`}`;
    if (current.kind === "compare" && catalog)
      return `${t`房源对比`}\n${catalog.list
        .filter((x) => selection.includes(x.key))
        .map((x) => `${x.title}\n${x.price_min_wan || t`待核实`} ${t`万元起`}`)
        .join("\n")}`;
    return "";
  };
  const status = (value: string) =>
    ({
      draft: t`草稿`,
      pending: t`待审核`,
      published: t`在售`,
      withdrawn: t`已下架`,
      waiting: t`等待对方`,
      active: t`进行中`,
      consensus: t`已达成共识`,
      completed: t`已完成`,
      closed: t`已结束`,
      dispute: t`核查中`,
      approved: t`已审核`,
      returned: t`待补正`,
      suspended: t`服务暂停`,
      rejected: t`待补充`,
      proposed: t`待确认`,
      countered: t`待确认改期`,
      confirmed: t`已确认`,
      canceled: t`已取消`,
      paid: t`已支付`,
      processing: t`处理中`,
      refund_review: t`退款核查中`,
      offered: t`待接单`,
      accepted: t`已接单`,
      declined: t`未接单`,
    })[value] || t`待核实`;
  const row = (label: string, action: () => void, detailText?: ReactNode, icon?: ReactNode) => (
    <button type="button" className="sm-setting-row" onClick={action}>
      {icon}
      <span>
        <strong>{label}</strong>
        {detailText && <small>{detailText}</small>}
      </span>
      <ChevronRight size={18} />
    </button>
  );
  const label = (key: string) =>
    ({
      city: t`城市`,
      budget: t`预算`,
      size: t`面积`,
      preferences: t`其他偏好`,
      dealBreakers: t`避坑红线`,
      kitchenPref: t`厨房偏好`,
      orientationPref: t`朝向与楼层偏好`,
      communityPref: t`小区与车位偏好`,
      rooms: t`户型`,
      commute: t`通勤`,
      area: t`区域`,
      price: t`总价（万元）`,
      conditions: t`具体交易条件`,
      scope: t`服务范围`,
      fee: t`约定费用（元）`,
      text: t`内容`,
      time: t`预约时间（北京时间）`,
      place: t`会合地点`,
      note: t`补充说明`,
    })[key] || key;
  const fields = (keys: string[], values: Record<string, unknown> = {}): Field[] =>
    keys.map((k) => ({
      key: k,
      label: label(k),
      value: textValue(values[k]),
      type:
        k === "time"
          ? "datetime-local"
          : ["price", "fee"].includes(k)
            ? "number"
            : k === "text" || k === "conditions" || k === "note"
              ? "textarea"
              : "text",
      required: true,
    }));
  const listingForm = (home: SellerHome) => {
    const { publicFields } = homeSummary(home);
    setForm({
      key: `review:${home.id}:${home.revision}`,
      title: t`提交房屋审核`,
      fields: [
        { key: "title", label: t`房屋名称`, required: true, value: publicFields.title },
        ...fields(["city", "area", "rooms"], publicFields),
        {
          key: "price",
          label: t`对外挂牌价（万元）`,
          required: true,
          type: "number",
          value: textValue(publicFields.price),
        },
        {
          key: "facts",
          label: t`公开展示的房屋情况`,
          type: "textarea",
          value: publicFields.facts,
          required: true,
        },
        ...(home.body.evidence_ref
          ? []
          : [{ key: "evidence_ref", label: t`产权核验资料凭据`, required: true }]),
      ],
      consent: t`我确认本人身份、房屋发布权和以上公开展示内容真实有效，知晓《安家社区公约》「一次发布虚假清出平台」的规定，同意提交审核。`,
      submit: async (values, client) => {
        await business(
          client,
          "journey",
          "draftSubmit",
          submitHome(home, values),
          t`已提交房屋审核`,
        );
        setForm(null);
      },
    });
  };
  const renderCase = () => {
    if (!c) return <p>{t`这项事项暂时无法访问。`}</p>;
    const appointment = object(c.data.appointment),
      terms = object(c.data.terms),
      handling = object(c.data[`handling_${c.side}`]);
    const isParty = c.side === "buyer" || c.side === "seller",
      ended = ["closed", "completed", "dispute", "withdrawal_review"].includes(c.status),
      participants = c.participant_credits || [],
      credit = thread?.credit || boot.credit,
      regretLeft = credit ? credit.regret_remaining : 1,
      paymentCountdown = c.status === "consensus" ? formatPaymentDeadline(c.payment_due_at) : "";
    return (
      <>
        <div className="sm-detail-summary">
          <small>{t`当前进展`}</small>
          <h2>{status(c.status)}</h2>
          <p>
            {t`参考总价`} <b>{c.price_wan}</b> {t`万元`}
          </p>
          {participants.length > 0 && (
            <section className="sm-participant-credits" aria-label={t`参与方信用分`}>
              {participants.map((p) => (
                <span key={`${p.role}:${p.label}`} className={`sm-credit-pill is-${p.tier}`}>
                  <strong>{p.label}</strong>
                  <span>{p.score_text}</span>
                </span>
              ))}
            </section>
          )}
        </div>
        <div className="sm-chat-charter-bar">
          <p>{COMMUNITY_CHARTER.chatBrief}</p>
          <Button variant="text" size="sm" onClick={() => open({ kind: "credit" })}>
            {t`查看社区公约`}
          </Button>
        </div>
        <div className="sm-timeline">
          {[t`确认需求`, t`房源核实与对接`, t`预约看房`, t`确认交易条件`, t`办理与交割`].map(
            (step, i) => (
              <div
                key={step}
                className={
                  i === 0 ||
                  i === 1 ||
                  (i === 2 && Object.keys(appointment).length) ||
                  (i === 3 && Object.keys(terms).length) ||
                  (i === 4 && c.status === "completed")
                    ? "is-done"
                    : ""
                }
              >
                <span>{i + 1}</span>
                <strong>{step}</strong>
              </div>
            ),
          )}
        </div>
        {c.messages.length > 0 && (
          <section className="sm-detail-section">
            <h2>{t`共同会话`}</h2>
            {c.messages.map((m) => (
              <div className="sm-shared-message" key={m.id}>
                <ChatMarkdown>{m.body}</ChatMarkdown>
              </div>
            ))}
          </section>
        )}
        {!ended && (
          <section className="sm-detail-section">
            <h2>{t`对接与沟通`}</h2>
            {c.data.conversation_open ? (
              row(t`发送共同会话消息`, () =>
                confirm(t`发送共同会话消息`, "message", {}, undefined, fields(["text"])),
              )
            ) : (
              <>
                <p className="sm-muted">{t`双方分别确认对接，适用方案生效后开通共同会话。`}</p>
                {isParty &&
                  row(t`确认本次对接`, () =>
                    confirm(
                      t`确认本次对接`,
                      "connectConfirm",
                      { consent: true },
                      t`我已核对当前对接对象与方案。`,
                    ),
                  )}
                {isParty &&
                  row(t`查看开通方案`, () =>
                    confirm(
                      t`申请开通会话`,
                      "payRequest",
                      {},
                      t`我已核对开通范围，申请按当前方案办理。`,
                    ),
                  )}
              </>
            )}
            {c.side === "seller" &&
              row(t`核实房屋答复`, () =>
                confirm(t`核实房屋答复`, "humanAnswer", {}, undefined, fields(["text"])),
              )}
          </section>
        )}
        <section className="sm-detail-section">
          <h2>{t`预约与看房`}</h2>
          {!!appointment.time && (
            <p>
              <Facts
                values={[
                  new Date(textValue(appointment.time)).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    hour12: false,
                  }),
                  t`北京时间`,
                  status(textValue(appointment.status)),
                ]}
              />
            </p>
          )}
          {!!appointment.place && <p>{textValue(appointment.place)}</p>}
          {!ended && (
            <>
              {c.side === "buyer" &&
                row(t`提出看房预约`, () =>
                  confirm(
                    t`提出看房预约`,
                    "book",
                    {},
                    t`我确认提交此看房时间，并遵守社区公约准时赴约（改期或取消请提前 4 小时沟通）。`,
                    fields(["time"]),
                  ),
                )}
              {c.side === "seller" &&
                row(t`回复预约`, () =>
                  confirm(t`回复预约`, "bookingReply", {}, undefined, [
                    {
                      key: "decision",
                      label: t`预约回复`,
                      options: [
                        { value: "confirm", label: t`确认时间` },
                        { value: "counter", label: t`提出改期` },
                        { value: "cancel", label: t`取消预约` },
                      ],
                      required: true,
                    },
                    ...fields(["time"]).map((f) => ({
                      ...f,
                      when: { key: "decision", value: "counter" },
                    })),
                  ]),
                )}
              {c.side === "buyer" &&
                appointment.status === "countered" &&
                row(t`确认改期`, () =>
                  confirm(
                    t`确认改期`,
                    "bookingAccept",
                    { accept: true },
                    t`我同意对方提出的新时间。`,
                  ),
                )}
              {isParty &&
                row(t`记录看房反馈`, () =>
                  confirm(t`记录看房反馈`, "visit", {}, undefined, fields(["text"])),
                )}
            </>
          )}
        </section>
        <section className="sm-detail-section">
          <h2>{t`交易条件`}</h2>
          {Object.keys(terms).length > 0 ? (
            <div className="sm-saved-facts">
              <p>
                <Facts
                  values={[
                    t`第 ${textValue(terms.version)} 版`,
                    `${textValue(terms.price)} ${t`万元`}`,
                  ]}
                />
              </p>
              <p>{textValue(terms.conditions)}</p>
              <p>
                <Facts
                  values={[
                    `${t`买家`}：${c.data.terms_buyer ? t`已确认` : t`待确认`}`,
                    `${t`卖家`}：${c.data.terms_seller ? t`已确认` : t`待确认`}`,
                  ]}
                />
              </p>
            </div>
          ) : (
            <p className="sm-muted">{t`双方看房反馈后，一起核对具体条件。`}</p>
          )}
          {!ended && isParty && (
            <>
              {row(t`提出交易条件`, () =>
                confirm(
                  t`提出交易条件`,
                  "terms",
                  {},
                  t`我确认向对方提出以上交易条件。`,
                  fields(["price", "conditions"]),
                ),
              )}
              {Object.keys(terms).length > 0 &&
                row(t`确认当前版本（成交 ✓）`, () =>
                  confirm(
                    t`确认当前交易条件（成交 ✓）`,
                    "termsConfirm",
                    { version: terms.version },
                    regretLeft > 0
                      ? t`我确认以上价格和交易条件；知晓成交后 3 天内须向平台付款，且主账号终身仅剩 1 次反悔机会（首次毁约扣 5 分，第二次起扣 20 分并限权 30 天）。`
                      : t`我确认以上价格和交易条件；知晓成交后 3 天内须向平台付款，且主账号终身反悔机会已用尽（再次单方毁约将扣 20 分并限权 30 天）。`,
                  ),
                )}
            </>
          )}
        </section>
        <section className="sm-detail-section">
          <h2>{t`办理与交割`}</h2>
          {paymentCountdown && (
            <p className="sm-payment-deadline" role="status">
              {paymentCountdown}
            </p>
          )}
          {!!handling.mode && (
            <p>
              <Facts
                values={[
                  handling.mode === "self" ? t`自行办理` : t`经纪服务`,
                  status(textValue(handling.status)),
                ]}
              />
            </p>
          )}
          {!!handling.scope && <p>{textValue(handling.scope)}</p>}
          {!!handling.progress && <p>{textValue(handling.progress)}</p>}
          {c.evidence.map((e) => (
            <p key={e.kind}>
              <Check size={14} />
              {{
                contract: t`合同凭据`,
                registration: t`登记凭据`,
                funds: t`资金凭据`,
                handover: t`交接凭据`,
              }[e.kind] || t`办理凭据`}
            </p>
          ))}
          {!ended && isParty && (
            <>
              {row(t`选择自行办理`, () =>
                confirm(
                  t`选择自行办理`,
                  "handling",
                  { mode: "self" },
                  t`我确认自行办理，不产生额外经纪服务费。`,
                ),
              )}
              {row(t`委托经纪人办理`, () =>
                confirm(
                  t`委托经纪人办理`,
                  "handling",
                  { mode: "broker" },
                  t`我已核对经纪人、服务范围、费用及付款方。`,
                  [
                    {
                      key: "broker",
                      label: t`经纪人`,
                      options: thread!.journeys.brokers.map((b) => ({
                        value: b.id,
                        label: `${b.name}（${b.city}）`,
                      })),
                      required: true,
                    },
                    ...fields(["scope", "fee"]),
                  ],
                ),
              )}
              {row(t`确认办理服务完成`, () =>
                confirm(t`确认办理服务完成`, "serviceAck", {}, t`我已核对约定服务确已完成。`),
              )}
              {row(t`确认交割结果`, () =>
                confirm(
                  t`确认交割结果`,
                  "resultConfirm",
                  {},
                  t`我已核对合同、登记、资金与交接凭据，确认我的办理结果。`,
                ),
              )}
              {c.side === "seller" &&
                row(t`确认结束销售`, () =>
                  confirm(t`确认结束销售`, "sold", {}, t`双方结果和凭据已一致，我确认结束销售。`),
                )}
            </>
          )}
          {!ended && c.side === "broker" && (
            <>
              {row(t`回复办理委托`, () =>
                confirm(
                  t`回复办理委托`,
                  "serviceReply",
                  { accept: true },
                  t`我同意按约定范围和费用提供服务。`,
                  [
                    {
                      key: "side",
                      label: t`服务对象`,
                      options: [
                        { value: "buyer", label: t`买家` },
                        { value: "seller", label: t`卖家` },
                      ],
                      required: true,
                    },
                  ],
                ),
              )}
              {row(t`更新办理进展`, () =>
                confirm(t`更新办理进展`, "serviceProgress", {}, undefined, [
                  {
                    key: "side",
                    label: t`服务对象`,
                    options: [
                      { value: "buyer", label: t`买家` },
                      { value: "seller", label: t`卖家` },
                    ],
                    required: true,
                  },
                  ...fields(["text"]),
                ]),
              )}
            </>
          )}
        </section>
        {!ended && isParty && (
          <section className="sm-detail-section">
            <h2>{t`授权与事项管理`}</h2>
            {row(t`授权经纪人跟进`, () =>
              confirm(
                t`授权经纪人跟进`,
                "delegate",
                { consent: true },
                t`我同意把本事项所需的条件摘要共享给所选经纪人，授权期限以方案为准。`,
                [
                  {
                    key: "broker",
                    label: t`经纪人`,
                    options: thread!.journeys.brokers.map((b) => ({
                      value: b.id,
                      label: `${b.name}（${b.city}）`,
                    })),
                    required: true,
                  },
                ],
              ),
            )}
            {row(t`允许经纪人加入共同会话`, () =>
              confirm(
                t`允许加入共同会话`,
                "jointConsent",
                { consent: true },
                t`我同意受托经纪人查看和参与本事项的共同会话。`,
              ),
            )}
            {row(t`结束我的经纪委托`, () =>
              confirm(t`结束我的经纪委托`, "revoke", {}, t`我确认结束我在本事项中的经纪委托。`),
            )}
            {c.side === "buyer" &&
              row(t`恢复自主找房`, () =>
                confirm(t`恢复自主找房`, "resume", {}, t`当前有效委托已结束，我确认恢复自主找房。`),
              )}
            {row(c.data.consensus_at ? t`成交后解除 / 反悔` : t`关闭本次对接`, () =>
              confirm(
                c.data.consensus_at ? t`成交后解除 / 反悔` : t`关闭本次对接`,
                "close",
                {},
                c.data.consensus_at
                  ? regretLeft > 0
                    ? t`若为单方毁约，将永久消耗主账号终身 1 次反悔机会并扣减 5 信用分；若双方友好协商解除请如实选择。`
                    : t`主账号终身 1 次反悔机会已用尽，再次单方毁约（第二次反悔无效）将扣减 20 信用分并限权 30 天。`
                  : t`我确认关闭本次对接，相关未结事项仍按原规则处理。`,
                c.data.consensus_at
                  ? [
                      {
                        key: "mutual_release",
                        label: t`解除方式`,
                        required: true,
                        value: "false",
                        options: [
                          { value: "false", label: t`单方反悔 / 毁约（按公约计分）` },
                          { value: "true", label: t`双方已友好协商一致解除（无责）` },
                        ],
                      },
                      ...fields(["text"]),
                    ]
                  : fields(["text"]),
              ),
            )}
          </section>
        )}
      </>
    );
  };

  return (
    <Dialog
      open={!!panel}
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogContent
        className="sm-sheet"
        overlayClassName="sm-sheet-backdrop"
        showCloseButton={false}
        style={{ "--sheet-drag": `${offset}px` } as React.CSSProperties}
        aria-describedby={undefined}
      >
        <div
          className="sm-sheet-toolbar"
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest("button")) return;
            drag.current = event.clientY;
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current !== null) setOffset(Math.max(0, event.clientY - drag.current));
          }}
          onPointerUp={() => {
            if (offset > 100) close();
            setOffset(0);
            drag.current = null;
          }}
          onPointerCancel={() => {
            setOffset(0);
            drag.current = null;
          }}
        >
          <Button variant="floating" size="icon-lg" aria-label={t`关闭详情`} onClick={close}>
            <X />
          </Button>
          <span className="sm-sheet-handle" />
          {savedShare() ? (
            <Button
              variant="floating"
              size="icon-lg"
              aria-label={t`分享当前详情`}
              onClick={() => {
                setSharing((v) => !v);
                setCopied(false);
              }}
            >
              <Share2 />
            </Button>
          ) : (
            <span className="sm-toolbar-spacer" />
          )}
        </div>
        <div className="sm-sheet-scroll" key={key}>
          {(stack.length > 0 || form || sharing) && (
            <Button variant="text" size="sm" onClick={() => (sharing ? setSharing(false) : back())}>
              <ChevronLeft />
              {t`返回`}
            </Button>
          )}
          <DialogTitle className="sm-sheet-title">
            {sharing ? t`分享预览` : form?.title || title}
          </DialogTitle>
          {error && (
            <p className="sm-inline-error" role="alert">
              {error}
            </p>
          )}
          {sharing ? (
            <div className="sm-share-preview">
              <pre>{savedShare()}</pre>
              <p className="sm-muted">{t`仅分享上方已保存的内容，不含私人对话。`}</p>
              <div className="sm-actions">
                <Button
                  variant="outline"
                  onClick={() =>
                    void run(async (client) => {
                      await navigator.clipboard.writeText(savedShare());
                      setCopied(true);
                    })
                  }
                >
                  {copied ? t`已复制` : t`复制内容`}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    downloadArtifactBytes(
                      "安家详情.txt",
                      "text/plain;charset=utf-8",
                      new TextEncoder().encode(savedShare()),
                    );
                  }}
                >{t`下载文本`}</Button>
                {typeof navigator.share === "function" && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      void run(async (client) => {
                        try {
                          await navigator.share({ title, text: savedShare() });
                        } catch (e) {
                          if ((e as Error).name !== "AbortError") throw e;
                        }
                      })
                    }
                  >{t`系统分享`}</Button>
                )}
              </div>
            </div>
          ) : form ? (
            <SavedForm
              key={`${key}:${form.key}`}
              form={form}
              initial={drafts.current[`${key}:${form.key}`]}
              change={(values) => {
                drafts.current[`${key}:${form.key}`] = values;
              }}
              busy={busy}
              submit={(values) =>
                void run(async (client) => {
                  await form.submit(values, client);
                  delete drafts.current[`${key}:${form.key}`];
                })
              }
            />
          ) : (
            <DetailContent
              {...{
                current,
                thread,
                boot,
                board,
                role,
                demand,
                catalog,
                setCatalog,
                listings,
                setListings,
                selection,
                setSelection,
                detail,
                row,
                status,
                fields,
                listingForm,
                setForm,
                busy,
                run,
                business,
                read,
                open,
                updateBoot,
                renderCase,
                close,
                label,
              }}
            />
          )}
          {busy && !form && (
            <p role="status" className="sm-thinking">
              <LoaderCircle size={16} className="sm-spin" />
              {t`正在整理`}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
