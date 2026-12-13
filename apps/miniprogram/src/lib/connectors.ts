import type { Journey } from "@rakazo/contracts/soulmate-client";
import { beijingTime, object } from "./detail-values";
import type { Details } from "./details";

const services = [
  {
    id: "calendar",
    name: "日历",
    icon: "calendar-days",
    group: "手机系统",
    api: "addPhoneCalendar",
    scope: "在已确认的看房预约中选择「加入手机日历」。每次添加前由你确认，不读取其他日程。",
  },
  {
    id: "album",
    name: "相册",
    icon: "image",
    group: "手机系统",
    api: "chooseMedia",
    scope: "在知己对话中点「＋」选择照片。只有你选中的照片会上传到该知己的素材中。",
  },
  {
    id: "wechat",
    name: "微信",
    icon: "wechat",
    group: "第三方应用",
    api: "chooseMessageFile",
    scope:
      "在知己对话中点「＋」选择微信文件。只有你选中的文件会上传到该知己的素材中，不读取聊天记录。",
  },
] as const;
type Service = (typeof services)[number];
type Source = Service["id"];
export const available = (api: Service["api"]) =>
  typeof wx !== "undefined" && typeof wx[api] === "function" && (wx.canIUse?.(api) ?? true);
function disabledKey(source: Source, id: string) {
  return ["soulmate", "connector", source, id, "disabled"].join(":");
}
export function allowed(source: Source, id: string) {
  return wx.getStorageSync(disabledKey(source, id)) !== true;
}

export async function calendarPermission() {
  try {
    return (await wx.getSetting()).authSetting["scope.addPhoneCalendar"];
  } catch {
    return undefined;
  }
}

function calendarLabel(value: boolean | undefined) {
  return value === true ? "已授权" : value === false ? "未授权" : "按需授权";
}

export function renderConnectors(view: Details) {
  const assistants = view.boot.assistants;
  const options = services.filter((s) => available(s.api));
  if (view.kind === "connections") {
    let group = "";
    for (const s of options) {
      if (group !== s.group) {
        group = s.group;
        view.heading(group);
      }
      const key = view.command(s.name, () => view.navigate("connector", s.id));
      const off = assistants.length > 0 && assistants.every((a) => !allowed(s.id, a.id));
      view.rows.push({
        key,
        kind: "connector",
        label: s.name,
        icon: s.icon,
        value: off
          ? "已停用"
          : s.id === "calendar"
            ? calendarLabel(view.calendarAccess)
            : "按次选择",
      });
    }
    if (!options.length) view.text("当前设备没有可用的连接器。");
    return;
  }
  const s = options.find((s) => s.id === view.id);
  if (!s) {
    view.text("当前设备不支持此连接器。");
    return;
  }
  view.title = s.name;
  view.text(s.scope);
  if (s.id === "calendar") {
    const label = view.calendarAccess === undefined ? "授权添加日程" : "管理日历授权";
    const key = view.command(label, async () => {
      try {
        if (view.calendarAccess === undefined)
          await wx.authorize({ scope: "scope.addPhoneCalendar" });
        else await wx.openSetting({});
      } catch {
        const permission = await calendarPermission();
        if (permission === undefined) throw Error("未获得日历授权，请在微信设置中检查权限。");
      }
      view.calendarAccess = await calendarPermission();
    });
    view.rows.push({
      key,
      kind: "connector",
      label,
      icon: s.icon,
      value: view.calendarAccess === undefined ? "" : calendarLabel(view.calendarAccess),
    });
  }
  if (!assistants.length) {
    view.text("新建知己后，可在这里管理它的使用范围。");
    return;
  }
  view.heading("本机可使用的知己");
  for (const a of assistants) {
    const selected = allowed(s.id, a.id);
    const key = view.command(a.name, async () => {
      wx.setStorageSync(disabledKey(s.id, a.id), selected);
    });
    view.rows.push({ key, kind: "toggle", label: a.name, selected });
  }
}

export function appointmentCalendar(view: Details, c: Journey) {
  const a = object(c.data.appointment);
  const id = view.thread?.assistant.id;
  if (!id || a.status !== "confirmed" || !available("addPhoneCalendar") || !allowed("calendar", id))
    return;
  const startTime = Math.floor(Date.parse(String(a.time)) / 1000);
  if (!Number.isFinite(startTime) || startTime <= Date.now() / 1000) return;
  const location = String(a.place || "");
  const key = ["soulmate", "calendar", c.id].join(":");
  const previous = wx.getStorageSync(key);
  const same = previous === startTime;
  const title = `看房 · ${c.title}`;
  view.button(
    same ? "本机已添加过日程" : "加入手机日历",
    async () => {
      const alarm = startTime - Date.now() / 1000 > 1800;
      const reminder = alarm ? "提前 30 分钟提醒" : "开始时提醒";
      const message = [
        title,
        beijingTime(a.time),
        location,
        reminder,
        previous
          ? same
            ? "本机已添加过这次预约。再次添加可能产生重复日程。"
            : "预约已改期，请在日历中核对旧日程。"
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      const answer = await wx.showModal({
        title: "加入手机日历",
        content: message,
        confirmText: same ? "再次添加" : "添加",
      });
      if (!answer.confirm) return;
      if (!allowed("calendar", id) || startTime <= Date.now() / 1000)
        throw Error("请检查日历使用范围和预约时间。");
      try {
        await wx.addPhoneCalendar({
          title,
          startTime,
          location,
          alarm: true,
          alarmOffset: alarm ? 1800 : 0,
        });
      } catch (error) {
        const reason = String((error as { errMsg?: string }).errMsg || "");
        if (/cancel/i.test(reason)) return;
        if (/denied|deny|auth/i.test(reason))
          throw Error("未获得日历权限，请在连接器中检查日历授权。");
        throw Error("未能添加日程，请检查手机日历权限后重试。");
      }
      wx.setStorageSync(key, startTime);
    },
    [],
    undefined,
    "calendar-days",
    "outline",
  );
}
