import type { BillingMode, DealCommission, PlanCard, RoleSubscription } from "./billing";
import { formatYuan, planStatus } from "./billing";
import { allowed, available } from "./connectors";
import { beijingTime } from "./detail-values";

export type MatchRole = "buyer" | "seller" | "broker";
export type MeetupCombination = "all_three" | "broker_buyer" | "broker_seller" | "buyer_seller";

export interface MatchListing {
  id: string;
  revision: number;
  consentVersion?: number;
  title: string;
  city: string;
  area: string;
  rooms: string;
  price: number;
  facts?: string;
  status?: string;
  photoCount?: number;
  videoCount?: number;
  changedAt?: string;
}

export interface MatchDemandLead {
  handoffId: string;
  demandId: string;
  revision: number;
  city: string;
  summary: Record<string, string>;
  createdAt?: string;
}

export interface MatchSuggestion {
  key: string;
  listing: MatchListing;
  demand: MatchDemandLead;
  score: number;
  reasons: string[];
  agentNote: string;
}

export interface MatchCard extends PlanCard {
  id: string;
  status: "invited" | "open" | "declined" | "closed";
  city: string;
  score: number;
  reasons: string[];
  agentNote: string;
  brokerNote: string;
  feeCents: number;
  caseId?: string | null;
  createdAt?: string;
  openedAt?: string | null;
  broker: { name: string; organization?: string };
  listing: MatchListing;
  demand: { id: string; revision: number; summary: Record<string, string> };
  buyerDecision: "pending" | "agreed" | "declined";
  sellerDecision: "pending" | "agreed" | "declined";
  buyerPayment: string;
  sellerPayment: string;
  buyerBillingMode?: BillingMode | null;
  sellerBillingMode?: BillingMode | null;
  myRole: MatchRole;
  peerBillingMode?: BillingMode | null;
  myReady?: boolean;
  peerReady?: boolean;
  myDecision: string;
  peerDecision?: string | null;
  peerPayment?: string | null;
  deal?: DealCommission | null;
  meetupsCount: number;
}

export type ResaleLead = {
  id: string;
  version: number;
  route: "buyer" | "seller" | "agent";
  stage: "found" | "buyer" | "seller" | "consented" | "ready" | "declined";
  task: "view" | "recommend" | "answer" | "introduce" | "progress";
  role: MatchRole;
  buys: boolean;
  sells: boolean;
  listingId: string;
  demandId: string;
  house: Pick<MatchListing, "title" | "city" | "area" | "rooms" | "price">;
  needs: Record<string, string>;
};

export function resaleCard(item: ResaleLead) {
  const { task, stage, house, needs, buys, sells } = item;
  const next = buys ? "卖家" : "买家";
  const first = buys ? "买家" : "卖家";
  const title =
    task === "recommend"
      ? buys && sells
        ? "两份委托有匹配"
        : buys
          ? "为买家找到新房源"
          : "为卖家找到新需求"
      : task === "answer"
        ? "经纪人请求确认意向"
        : task === "introduce"
          ? first + "已同意引荐"
          : stage === "ready"
            ? "双方已同意引荐"
            : stage === "declined"
              ? "对方已婉拒引荐"
              : stage === "consented"
                ? "已回复，等待经纪人引荐"
                : "等待" + (stage === "buyer" ? "买家" : "卖家") + "确认";
  const action =
    task === "recommend"
      ? "推荐给" + first
      : task === "introduce"
        ? "征询" + next
        : task === "answer"
          ? "同意引荐"
          : "";
  return {
    ...item,
    title,
    action,
    houseLine: [house.title, house.area, house.rooms, house.price + " 万"].join(" · "),
    demandLine: demandText(needs),
  };
}

export interface MatchOverview {
  assigned?: boolean;
  leads?: ResaleLead[];
  approved?: boolean;
  listings?: MatchListing[];
  demands?: MatchDemandLead[];
  suggestions?: MatchSuggestion[];
  matchNotice?: string;
  matches: MatchCard[];
  subscription?: RoleSubscription | null;
  subscriptionFeeCents?: number | null;
  commissionRateBps?: number;
  feeCents: number;
  payMode: "wechat_jsapi" | "local_sandbox" | "unavailable";
}

export interface GroupMessage {
  id: string;
  body: string;
  kind: string;
  createdAt: string;
  senderRole: MatchRole;
}

export interface MeetupItem {
  followup?: "discuss" | "skip" | "pause" | "report" | "finish";
  resumedAt?: string;
  id: string;
  revision: number;
  combination: MeetupCombination;
  title: string;
  scheduledAt: string;
  place: string;
  address?: string;
  latitude?: number | null;
  longitude?: number | null;
  note?: string;
  proposedBy: MatchRole;
  brokerConfirmed: boolean;
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  status: "proposed" | "countered" | "confirmed" | "declined" | "canceled";
  endedBy?: string | null;
  createdAt: string;
}

export interface GroupState {
  canScheduleMeetup?: boolean;
  match: MatchCard;
  messages: GroupMessage[];
  meetups: MeetupItem[];
}

export function demandText(summary: Record<string, string> = {}): string {
  return ["city", "area", "rooms", "size", "budget"]
    .map((key) => summary[key])
    .filter(Boolean)
    .join(" · ");
}

export function listingText(listing: Partial<MatchListing> = {}): string {
  return [
    listing.city,
    listing.area,
    listing.rooms,
    listing.price ? `挂牌 ${listing.price} 万` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export const COMBINATION_OPTIONS: {
  value: MeetupCombination;
  label: string;
  roles: MatchRole[];
}[] = [
  { value: "broker_buyer", label: "经纪人 + 买家见面", roles: ["broker", "buyer"] },
  { value: "broker_seller", label: "经纪人 + 卖家见面", roles: ["broker", "seller"] },
  { value: "buyer_seller", label: "买卖双方见面", roles: ["buyer", "seller"] },
];

export function combinationLabel(combo: MeetupCombination): string {
  return (
    {
      all_three: "多方见面",
      broker_buyer: "经纪人 + 买家",
      broker_seller: "经纪人 + 卖家",
      buyer_seller: "买卖双方见面",
    }[combo] || "见面确认"
  );
}

export function combinationOptionsForRole(role: MatchRole) {
  return COMBINATION_OPTIONS.filter((item) => item.roles.includes(role));
}

export function meetupSummary(items: Pick<MeetupItem, "status">[]) {
  const pending = items.filter((x) => x.status === "proposed" || x.status === "countered").length;
  const confirmed = items.filter((x) => x.status === "confirmed").length;
  if (!pending && !confirmed) return items.length ? "历史看房 " + items.length : "";
  return [pending && "看房待确认 " + pending, confirmed && "已确认 " + confirmed]
    .filter(Boolean)
    .join(" · ");
}

export function meetupStatusLabel(status: MeetupItem["status"], endedBy?: string | null): string {
  const actor =
    endedBy === "both"
      ? "买卖双方均"
      : endedBy === "buyer"
        ? "买家"
        : endedBy === "seller"
          ? "卖家"
          : endedBy === "broker"
            ? "经纪人"
            : "";
  if (status === "declined") return actor ? `${actor}已婉拒` : "已婉拒";
  if (status === "canceled") return actor ? `${actor}已取消` : "已取消";
  return (
    {
      proposed: "待确认",
      countered: "已改期 · 待确认",
      confirmed: "已确认",
    }[status] || status
  );
}

export function matchStatusLabel(m: MatchCard): string {
  const fee = formatYuan(m.feeCents);
  if (m.status === "open") {
    return m.meetupsCount ? `沟通已开通 · ${m.meetupsCount} 个见面确认` : "沟通已开通";
  }
  if (m.status === "declined") {
    const bothDeclined = m.buyerDecision === "declined" && m.sellerDecision === "declined";
    if (bothDeclined) return "买卖双方均已婉拒，本次撮合已结束";
    const decliner = m.buyerDecision === "declined" ? "买家" : "卖家";
    if (m.myPayment === "refund_review")
      return `${decliner}已婉拒 · 你已付的 ¥${fee} 已进入退费核查`;
    if (m.myPayment === "refunded") return `${decliner}已婉拒 · 你已付的 ¥${fee} 已原路退回`;
    if (m.myDecision === "declined") return "你已婉拒本次撮合，未产生费用";
    return `${decliner}已婉拒，本次撮合已结束`;
  }
  if (m.status === "closed") return "本次撮合已结束";
  if (m.identityReview) return planStatus(m, "对方");
  if (m.myRole === "broker") {
    return `买家${m.buyerDecision === "agreed" ? "已同意" : "待确认"} · 卖家${m.sellerDecision === "agreed" ? "已同意" : "待确认"}`;
  }
  if (m.myPayment === "paid" && !m.myBillingMode) return `你已支付 ¥${fee} · 等待对方回应`;
  return planStatus(m, "对方");
}

export function canReplyMeetup(item: MeetupItem, role: MatchRole): boolean {
  if (item.status === "declined" || item.status === "canceled") return false;
  if (item.combination === "all_three") return true;
  if (item.combination === "broker_buyer") return role === "broker" || role === "buyer";
  if (item.combination === "broker_seller") return role === "broker" || role === "seller";
  if (item.combination === "buyer_seller") return role === "buyer" || role === "seller";
  return false;
}

export function alreadyConfirmedMeetup(item: MeetupItem, role: MatchRole): boolean {
  if (role === "broker") return item.brokerConfirmed;
  if (role === "buyer") return item.buyerConfirmed;
  return item.sellerConfirmed;
}

export function meetupParticipantSummary(item: MeetupItem): string {
  const state = (role: MatchRole, confirmed: boolean) => {
    if (
      item.status === "declined" &&
      (item.endedBy === role || (item.endedBy === "both" && !confirmed))
    ) {
      return "已婉拒";
    }
    if (item.status === "canceled" && item.endedBy === role) return "已取消";
    return confirmed ? "已确认" : "待确认";
  };
  const parts: string[] = [];
  if (["all_three", "broker_buyer", "broker_seller"].includes(item.combination)) {
    parts.push(`经纪人${state("broker", item.brokerConfirmed)}`);
  }
  if (["all_three", "broker_buyer", "buyer_seller"].includes(item.combination)) {
    parts.push(`买家${state("buyer", item.buyerConfirmed)}`);
  }
  if (["all_three", "broker_seller", "buyer_seller"].includes(item.combination)) {
    parts.push(`卖家${state("seller", item.sellerConfirmed)}`);
  }
  return parts.join(" · ");
}

export function roleSpeakerLabel(role: MatchRole, brokerName?: string): string {
  if (role === "buyer") return "买家";
  if (role === "seller") return "卖家";
  return brokerName ? `经纪人 · ${brokerName}` : "经纪人";
}

function invokeWx<T = unknown>(method: string, options: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const fn = (wx as unknown as Record<string, (arg: Record<string, unknown>) => void>)[method];
    if (typeof fn !== "function") {
      reject(Error("当前微信版本不支持该操作。"));
      return;
    }
    fn({ ...options, success: resolve, fail: reject });
  });
}

export async function openPublicListingMedia(
  callFn: <T>(op: string, input?: Record<string, unknown>) => Promise<T>,
  assistantId: string,
  listingId: string,
  revision: number,
  kind: "photo" | "video",
  count: number,
) {
  if (!count) throw Error(kind === "video" ? "该房源暂无公开视频。" : "该房源暂无公开照片。");
  const urls = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const { url } = await callFn<{ url: string }>("sellerMarket", {
        assistantId,
        action: kind,
        listing: listingId,
        revision,
        index,
      });
      if (!url || !/^https?:\/\//.test(url)) throw Error("素材暂时无法打开，请稍后重试。");
      return url;
    }),
  );
  if (kind === "photo") {
    await wx.previewImage({ current: urls[0], urls });
    return;
  }
  if (typeof wx.previewMedia === "function") {
    await wx.previewMedia({
      sources: urls.map((url) => ({ url, type: "video" as const })),
      current: 0,
    });
    return;
  }
  throw Error("当前微信版本不支持播放视频预览。");
}

export async function openMeetupLocation(item: MeetupItem) {
  if (
    typeof item.latitude === "number" &&
    typeof item.longitude === "number" &&
    typeof wx.openLocation === "function"
  ) {
    await invokeWx("openLocation", {
      latitude: item.latitude,
      longitude: item.longitude,
      name: item.place,
      address: item.address || item.place,
      scale: 16,
    });
    return;
  }
  await wx.showModal({
    title: item.place,
    content: item.address || "未标注坐标，可复制地址在地图中搜索导航。",
    confirmText: "复制地址",
    cancelText: "关闭",
    success(res) {
      if (res.confirm) wx.setClipboardData?.({ data: item.address || item.place });
    },
  });
}

export async function pickMeetupLocation(): Promise<{
  place: string;
  address: string;
  latitude: number;
  longitude: number;
} | null> {
  if (typeof wx.chooseLocation !== "function") return null;
  try {
    const picked = await invokeWx<{
      name?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
    }>("chooseLocation", {});
    if (!picked || typeof picked.latitude !== "number" || typeof picked.longitude !== "number") {
      return null;
    }
    return {
      place: picked.name || picked.address || "已选地点",
      address: picked.address || picked.name || "",
      latitude: picked.latitude,
      longitude: picked.longitude,
    };
  } catch (err) {
    const msg = String((err as { errMsg?: string })?.errMsg || "");
    if (/cancel/i.test(msg)) return null;
    return null;
  }
}

export async function addMeetupToCalendar(assistantId: string, item: MeetupItem): Promise<boolean> {
  if (item.status !== "confirmed") throw Error("请先等参与方确认见面后再加入日历。");
  if (!available("addPhoneCalendar")) throw Error("当前设备暂不支持写入系统日历。");
  if (!allowed("calendar", assistantId)) {
    throw Error("当前知己未开启日历连接器，请在「连接器」中开启。");
  }
  const startTime = Math.floor(Date.parse(item.scheduledAt) / 1000);
  if (!Number.isFinite(startTime) || startTime <= Date.now() / 1000) {
    throw Error("约定时间已过，无法写入日历。");
  }
  const key = `soulmate:meetup-calendar:${item.id}`;
  const previous = wx.getStorageSync?.(key);
  const same = previous === startTime;
  const title = `${combinationLabel(item.combination)} · ${item.title}`;
  const location = [item.place, item.address].filter(Boolean).join(" ");
  const alarm = startTime - Date.now() / 1000 > 1800;
  const answer = await wx.showModal({
    title: "加入手机日历",
    content: [
      title,
      beijingTime(item.scheduledAt),
      location,
      alarm ? "提前 30 分钟提醒" : "开始时提醒",
      same ? "本机已添加过这次见面，再次添加可能产生重复日程。" : "",
    ]
      .filter(Boolean)
      .join("\n"),
    confirmText: same ? "再次添加" : "添加",
  });
  if (!answer.confirm) return false;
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
    if (/cancel/i.test(reason)) return false;
    if (/denied|deny|auth/i.test(reason))
      throw Error("未获得日历权限，请在微信设置或连接器中检查授权。");
    throw Error("未能添加日程，请检查手机日历权限后重试。");
  }
  wx.setStorageSync?.(key, startTime);
  return true;
}
