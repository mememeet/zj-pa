import type { OverviewResult, OverviewState } from "@rakazo/contracts/soulmate-client";
import { bootstrap, call, requestId } from "./api";

export type {
  OverviewPrivate,
  OverviewResult,
  OverviewState,
} from "@rakazo/contracts/soulmate-client";

let cached: OverviewState | undefined;
let session: string | undefined;
let incoming: OverviewResult | undefined;
export function incomingOverview(result?: OverviewResult) {
  if (result) {
    incoming = result;
    return;
  }
  const value = incoming;
  incoming = undefined;
  return value;
}
export async function askOverview(text: string, entry?: "home") {
  const result = await call<OverviewResult>("overviewSend", { text, entry });
  if (cached && !cached.messages.some((m) => m.payload.turnId === result.turnId)) {
    cached.messages.push(
      { id: `${result.turnId}-user`, kind: "user", body: text, payload: {} as OverviewResult },
      {
        id: `${result.turnId}-assistant`,
        kind: "assistant",
        body: result.reply || "",
        payload: result,
      },
    );
  }
  return result;
}
export const overviewCache = () => cached;
export async function overviewState() {
  cached = await call<OverviewState>("overviewState", { useDefaultName: true });
  return cached;
}
export async function overviewName(name: string) {
  cached = await call<OverviewState>("overviewName", { name });
  await bootstrap();
  return cached;
}
export async function overviewSession() {
  session ??= await requestId();
  return session;
}
export function clearOverview() {
  cached = undefined;
  session = undefined;
  incoming = undefined;
  for (const key of wx.getStorageInfoSync().keys)
    if (key.startsWith("soulmate:overview:") || key.startsWith("soulmate:handoff:"))
      wx.removeStorageSync(key);
}
export async function routeOverview(result: OverviewResult, replace = false) {
  if (result.kind === "space" && result.domain) {
    if (result.text) {
      wx.setStorageSync(`soulmate:space_handoff:${result.domain}`, {
        text: result.text,
      });
    }
    const options = { url: `/pages/space/index?domain=${encodeURIComponent(result.domain)}` };
    if (replace) await wx.redirectTo(options);
    else await wx.navigateTo(options);
    return;
  }
  if (result.kind !== "route" || !result.assistantId) return;
  if (result.text)
    wx.setStorageSync(`soulmate:handoff:${result.assistantId}`, {
      text: result.text,
      requestId: result.forwardId,
    });
  void bootstrap().catch(() => undefined);
  const options = { url: `/pages/chat/index?id=${result.assistantId}&fromOverview=1` };
  if (replace) await wx.redirectTo(options);
  else await wx.navigateTo(options);
}
const topicLabels: Record<string, string> = {
  requirements: "需求",
  budget: "预算与资金安排",
  location: "区域",
  commute: "通勤",
  properties: "房源",
  appointment: "预约",
  transaction: "办理进展",
  materials: "资料",
  service: "经纪服务",
  general: "安家想法",
};
export const describeSources = (items: OverviewState["sources"]) =>
  items.map((source) => ({
    ...source,
    messageSummary: source.topic ? `最近聊到${topicLabels[source.topic] || "安家事项"}` : "",
    summary: Object.values(source.facts).filter(Boolean).join(" · ") || "还没有已确认的条件",
    status: source.pending
      ? "正在整理进展"
      : source.failed
        ? "有回复等待重试"
        : source.messageCount
          ? `已交流${source.messageCount}条消息`
          : "刚刚开始",
  }));
