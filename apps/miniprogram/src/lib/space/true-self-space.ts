import { beijingTime } from "../detail-values";
import type { Details, Row } from "../details";

export type SpaceDomainId = "play" | "work" | "friends" | "food" | "anjia";

export interface SpaceItem {
  id: string;
  domain: SpaceDomainId;
  kind: "offer" | "need";
  title: string;
  summary: string;
  city: string;
  tags: string[];
  visibility: "private" | "published";
  status: "active" | "paused" | "archived";
  updatedAt: string;
}

export interface SpaceMatch {
  myItemId: string;
  myTitle: string;
  myKind: "offer" | "need";
  peerItemId: string;
  peerTitle: string;
  peerSummary: string;
  peerCity: string;
  peerTags: string[];
  peerKind: "offer" | "need";
  domain: SpaceDomainId;
  updatedAt: string;
  roomId?: string | null;
  roomStatus?: string | null;
  score: number;
  reason: string;
}

export interface SpaceRoomSummary {
  id: string;
  domain: SpaceDomainId;
  status: "open" | "closed";
  myTitle: string;
  peerTitle: string;
  peerSummary: string;
  peerCity: string;
  lastMessage?: string | null;
  messageCount: number;
  updatedAt: string;
}

export interface SpaceMessage {
  id: string;
  kind?: "user" | "assistant";
  mine?: boolean;
  body: string;
  createdAt: string;
}

export interface SpaceListResponse {
  items: SpaceItem[];
  matches: SpaceMatch[];
  rooms: SpaceRoomSummary[];
  messages: SpaceMessage[];
}

export interface SpaceRoomDetail {
  room: { id: string; domain: SpaceDomainId; status: "open" | "closed" };
  messages: SpaceMessage[];
}

export const SPACE_DOMAINS: Record<
  SpaceDomainId,
  { label: string; short: string; greeting: string; placeholder: string }
> = {
  play: {
    label: "休闲娱乐",
    short: "休闲娱乐",
    greeting:
      "你好，我是你的休闲娱乐知己。想去哪儿玩、住民宿、约运动搭子，或者你有民宿/活动想分享给大家？随便聊聊就行，不用填表，我会帮你整理到「真我空间」。",
    placeholder: "聊聊想去哪儿玩、住民宿或约搭子…",
  },
  work: {
    label: "求职招聘",
    short: "求职招聘",
    greeting:
      "你好，我是你的求职招聘知己。最近在找工作、看兼职/顾问机会，还是在招靠谱伙伴？直接聊聊方向、技能或岗位就行，不用填表，我会帮你整理成清晰的供需卡片。",
    placeholder: "聊聊求职意向、技能或招募岗位…",
  },
  friends: {
    label: "交个朋友",
    short: "交个朋友",
    greeting:
      "你好，我是你的同城交友知己。想认识什么样的新朋友、找哪类同好，或者介绍一下你自己？随便聊聊兴趣和城市就行，不会强迫你填任何不想说的信息。",
    placeholder: "聊聊兴趣爱好或想结识的朋友…",
  },
  food: {
    label: "美食空间",
    short: "美食空间",
    greeting:
      "你好，我是你的美食空间知己。想找同城地道好店、约饭搭子，还是有拿手私厨/餐厅想推荐给大家？直接说说口味、城市或想法就行，聊到的我会帮你记进「真我空间」。",
    placeholder: "聊聊想吃的美食、约饭或好店…",
  },
  anjia: {
    label: "安家",
    short: "安家",
    greeting: "安家事项请回到安家知己继续。",
    placeholder: "说说你的想法…",
  },
};

export function domainLabel(domain: string) {
  return SPACE_DOMAINS[domain as SpaceDomainId]?.label || domain;
}

const DOMAIN_OPTIONS = [
  { value: "play", label: "休闲娱乐" },
  { value: "work", label: "求职招聘" },
  { value: "friends", label: "交个朋友" },
  { value: "food", label: "美食空间" },
];

const KIND_OPTIONS = [
  { value: "need", label: "我近期需要（需求）" },
  { value: "offer", label: "我能提供（供给）" },
];

async function reloadSpace(view: Details) {
  view.spaceState = await view.client.call<SpaceListResponse>("space", { action: "list" });
  view.render();
}

export function renderTrueSelfSpace(view: Details) {
  const data = view.spaceState;
  const items = data?.items || [];
  const matches = data?.matches || [];
  const rooms = data?.rooms || [];

  view.rows.push({
    key: "space-summary",
    kind: "summary",
    label: "真我空间",
    caption: "你的个人供需货架 · 默认仅自己可见",
    value: `已整理 ${items.length} 条供需 · ${matches.length} 条互补匹配 · ${rooms.length} 个对接会话`,
  });

  const addKey = view.action(
    "手动新增一条供给或需求",
    async (values) => {
      const tags = (values.tags || "")
        .split(/[，,、\s]+/)
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 6);
      await view.client.call("space", {
        action: "upsertItem",
        domain: values.domain || "work",
        kind: values.kind || "need",
        title: values.title,
        city: values.city || "",
        summary: values.summary || "",
        tags,
        visibility: "private",
      });
      await reloadSpace(view);
    },
    [
      { key: "domain", label: "所属领域", value: "work", required: true, options: DOMAIN_OPTIONS },
      { key: "kind", label: "类型", value: "need", required: true, options: KIND_OPTIONS },
      { key: "title", label: "一句话概括", required: true },
      { key: "city", label: "城市（选填）", required: false },
      { key: "summary", label: "详细说明（选填）", type: "textarea", required: false },
      { key: "tags", label: "关键词标签（空格或逗号分隔，选填）", required: false },
    ],
    undefined,
    "plus",
  );
  const addAction = view.actions.get(addKey);
  if (addAction) addAction.submitLabel = "保存到真我空间";

  if (rooms.length) {
    view.heading("进行中的供需对接");
    for (const r of rooms) {
      const actions: NonNullable<Row["actions"]> = [
        {
          label: "进入对话",
          primary: r.status === "open",
          key: view.command("进入对话", () => view.navigate("spaceRoom", r.id)),
        },
      ];
      view.rows.push({
        key: `space-room-${r.id}`,
        kind: "record",
        label: r.peerTitle,
        caption: `${domainLabel(r.domain)}${r.peerCity ? ` · ${r.peerCity}` : ""} · 对应「${r.myTitle}」`,
        badge: r.status === "open" ? "沟通中" : "已结束",
        body: r.lastMessage || r.peerSummary || "点击进入实名对话，线下/自行协商。",
        actions,
      });
    }
  }

  if (matches.length) {
    view.heading("AI 匹配到的互补供需");
    for (const m of matches) {
      const actions: NonNullable<Row["actions"]> = [];
      if (m.roomId) {
        actions.push({
          label: "继续对话",
          primary: true,
          key: view.command("继续对话", () => view.navigate("spaceRoom", m.roomId!)),
        });
      } else {
        const connectKey = view.command(
          "发起实名对接",
          async (values) => {
            const res = await view.client.call<{ roomId: string }>("space", {
              action: "connect",
              myItemId: m.myItemId,
              peerItemId: m.peerItemId,
              greeting: values.greeting || "",
            });
            await reloadSpace(view);
            if (res?.roomId) await view.navigate("spaceRoom", res.roomId);
          },
          [
            {
              key: "greeting",
              label: "首条打招呼内容（选填）",
              type: "textarea",
              required: false,
              value: `你好，我在「${domainLabel(m.domain)}」看到你的「${m.peerTitle}」，想进一步沟通了解。`,
            },
          ],
          "发起一对一对接需要完成微信实人核身（eID），双方沟通及后续交易请自行核实身份与安全。",
        );
        const ca = view.actions.get(connectKey);
        if (ca) ca.submitLabel = "确认发起实名对接";
        actions.push({ label: "实名对接", primary: true, key: connectKey });
      }
      view.rows.push({
        key: `space-match-${m.myItemId}-${m.peerItemId}`,
        kind: "record",
        label: m.peerTitle,
        caption: `${domainLabel(m.domain)} · ${m.peerKind === "offer" ? "对方供给" : "对方需求"}${m.peerCity ? ` · ${m.peerCity}` : ""}`,
        badge: `匹配度 ${m.score}`,
        body: [m.peerSummary, m.reason].filter(Boolean).join("\n"),
        actions,
      });
    }
  }

  const offers = items.filter((i) => i.kind === "offer");
  const needs = items.filter((i) => i.kind === "need");

  const renderGroup = (heading: string, list: SpaceItem[], emptyText: string) => {
    view.heading(heading);
    if (!list.length) {
      view.text(emptyText);
      return;
    }
    for (const item of list) {
      const published = item.visibility === "published";
      const toggleLabel = published ? "转为仅自己可见" : "发布去匹配";
      const toggleKey = view.command(
        toggleLabel,
        async () => {
          await view.client.call("space", {
            action: "setVisibility",
            id: item.id,
            visibility: published ? "private" : "published",
            status: "active",
          });
          await reloadSpace(view);
        },
        [],
        published
          ? `确认将「${item.title}」设为仅自己可见？停止新匹配。`
          : `确认公开发布「${item.title}」到${domainLabel(item.domain)}供需池，由 AI 自动匹配互补供需？`,
      );
      const editKey = view.command(
        "编辑",
        async (values) => {
          const tags = (values.tags || "")
            .split(/[，,、\s]+/)
            .map((x) => x.trim())
            .filter(Boolean)
            .slice(0, 6);
          await view.client.call("space", {
            action: "upsertItem",
            id: item.id,
            domain: item.domain,
            kind: item.kind,
            title: values.title,
            city: values.city || "",
            summary: values.summary || "",
            tags,
            visibility: item.visibility,
          });
          await reloadSpace(view);
        },
        [
          { key: "title", label: "一句话概括", value: item.title, required: true },
          { key: "city", label: "城市", value: item.city, required: false },
          {
            key: "summary",
            label: "详细说明",
            type: "textarea",
            value: item.summary,
            required: false,
          },
          {
            key: "tags",
            label: "标签",
            value: (item.tags || []).join(" "),
            required: false,
          },
        ],
      );
      const delKey = view.command(
        "删除",
        async () => {
          await view.client.call("space", { action: "deleteItem", id: item.id });
          await reloadSpace(view);
        },
        [],
        `确认删除「${item.title}」？`,
      );
      view.rows.push({
        key: `space-item-${item.id}`,
        kind: "record",
        label: item.title,
        caption: [
          domainLabel(item.domain),
          item.city,
          item.tags?.length ? item.tags.join(" · ") : "",
        ]
          .filter(Boolean)
          .join(" · "),
        badge: published ? "匹配中" : "仅自己可见",
        body: item.summary || "可在对应探索领域继续和小安聊，AI 会自动帮你丰富内容。",
        actions: [
          { label: toggleLabel, primary: !published, key: toggleKey },
          { label: "编辑", key: editKey },
          { label: "删除", destructive: true, key: delKey },
        ],
      });
    }
  };

  renderGroup(
    "我能提供（供给）",
    offers,
    "在首页进入休闲娱乐、求职招聘、交个朋友或美食空间聊两句，AI 会帮你把能提供的资源/技能整理到这里。",
  );
  renderGroup(
    "我近期需要（需求）",
    needs,
    "聊到近期的出行、求职、交友或美食需求时，AI 会自动沉淀到这里，确认发布后即可匹配。",
  );
}

export function renderSpaceRoom(view: Details) {
  const detail = view.spaceRoomState;
  if (!detail) {
    view.text("未找到该对接会话。");
    return;
  }
  const open = detail.room.status === "open";
  view.rows.push({
    key: "space-room-head",
    kind: "summary",
    label: `${domainLabel(detail.room.domain)} · 实名对接`,
    caption: open ? "双方已实名认证 · 自由沟通" : "本次对接已结束",
    value: "平台仅提供供需撮合，线下见面或交易请注意核实身份与安全。",
  });

  if (!detail.messages.length) {
    view.text("还没有消息，发一句打个招呼吧。");
  } else {
    for (const msg of detail.messages) {
      view.rows.push({
        key: `space-msg-${msg.id}`,
        kind: "record",
        label: msg.mine ? "我" : "对方",
        caption: beijingTime(msg.createdAt),
        body: msg.body,
      });
    }
  }

  if (open) {
    const sendKey = view.command(
      "发送消息",
      async (values) => {
        await view.client.call("space", {
          action: "sendMessage",
          roomId: detail.room.id,
          body: values.body,
        });
        view.spaceRoomState = await view.client.call<SpaceRoomDetail>("space", {
          action: "roomMessages",
          roomId: detail.room.id,
        });
        view.render();
      },
      [{ key: "body", label: "消息内容", type: "textarea", required: true }],
    );
    const sendAction = view.actions.get(sendKey);
    if (sendAction) sendAction.submitLabel = "发送";
    view.stickyAction = { key: sendKey, label: "发消息", icon: "send" };

    view.button(
      "结束本次对接",
      async () => {
        await view.client.call("space", { action: "closeRoom", roomId: detail.room.id });
        view.spaceRoomState = await view.client.call<SpaceRoomDetail>("space", {
          action: "roomMessages",
          roomId: detail.room.id,
        });
        view.render();
      },
      [],
      "确认结束本次对接？结束后双方不可再发送新消息。",
      undefined,
      "outline",
    );
  }
}
