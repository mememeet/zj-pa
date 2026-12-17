import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import {
  COMMUNITY_CHARTER,
  homeSummary,
  intakeSummary,
  privateHomes,
} from "@rakazo/contracts/soulmate-client";
import { Button, Input, Textarea } from "@rakazo/ui-web";
import {
  ArrowUp,
  Camera,
  CarFront,
  ChevronRight,
  Ellipsis,
  LoaderCircle,
  Menu,
  Mountain,
  Paperclip,
  Plug,
  Plus,
  Sofa,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { HashRouter, useLocation, useNavigate } from "react-router-dom";
import { useEventListener } from "../../lib/use-event-listener";
import { AgentActivity } from "./AgentActivity";
import { assetLink, bootstrap, call, cloud, reconnectLocalRuntime, signedIn } from "./client";
import type { Panel } from "./DetailPages";
import { DetailPages } from "./DetailPages";
import { Facts } from "./Facts";
import { HomeMap } from "./HomeMap";
import type { Asset, Assistant, Bootstrap, Role, Thread } from "./types";
import { useCloudAction } from "./use-cloud-action";
import elephant from "./xiaoan.png";

export function Soulmate() {
  return (
    <HashRouter>
      <Workspace />
    </HashRouter>
  );
}
function Workspace() {
  const { t } = useLingui();
  const location = useLocation(),
    navigate = useNavigate();
  const [session, setSession] = useState<boolean | null>(null);
  const [boot, setBoot] = useState<Bootstrap>({
    assistants: [],
    preferences: {},
    memories: [],
    connections: [],
  });
  const [threads, setThreads] = useState<Record<string, Thread>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftRef = useRef(drafts);
  draftRef.current = drafts;
  const [attachments, setAttachments] = useState<Record<string, Asset[]>>({});
  const [error, setError] = useState("");
  const [sidebar, setSidebar] = useState(false);
  const narrowQuery = useMemo(() => matchMedia("(max-width:760px)"), []);
  const [narrow, setNarrow] = useState(narrowQuery.matches);
  useEventListener(narrowQuery, "change", () => setNarrow(narrowQuery.matches));
  useEventListener(window, "keydown", (event) => {
    if (event.key === "Escape" && sidebar) setSidebar(false);
  });
  const draftJobs = useRef<Record<string, Promise<unknown>>>({});
  const queuedDrafts = useRef<Record<string, string>>({});
  const sending = useRef(new Set<string>());
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [loginAfter, setLoginAfter] = useState("/new");
  const [creatingRole, setCreatingRole] = useState<Role | null>(null);
  const [charterChecked, setCharterChecked] = useState(false);
  const inputFile = useRef<HTMLInputElement>(null),
    chatScroll = useRef<HTMLDivElement>(null);
  const positions = useRef<Record<string, number>>({});
  const id = location.pathname.split("/")[2] || "";
  const thread = threads[id];
  const profile = thread ? intakeSummary(thread) : undefined;
  const home =
    thread?.assistant.role === "seller"
      ? privateHomes(thread.journeys.drafts)
          .map(homeSummary)
          .find((h) => h.visible)
      : undefined;
  const startAction = useCloudAction(`start:${location.pathname}`, setError);
  const turnAction = useCloudAction(`turn:${id}`, setError);
  const materialAction = useCloudAction("materials", setError);
  const busy = startAction.pending || materialAction.pending;
  const answering = turnAction.pending;

  const active = thread?.assistant || boot.assistants.find((a) => a.id === id);
  const roleName = (role: Role) => ({ buyer: t`买家`, seller: t`卖家`, broker: t`经纪人` })[role];
  const acceptThread = (value: Thread) => {
    if (!(value.assistant.id in queuedDrafts.current) || sending.current.has(value.assistant.id))
      queuedDrafts.current[value.assistant.id] = value.assistant.draft;
    setThreads((all) => ({ ...all, [value.assistant.id]: value }));
    setBoot((all) => ({
      ...all,
      assistants: [value.assistant, ...all.assistants.filter((a) => a.id !== value.assistant.id)],
    }));
    setDrafts((all) =>
      Object.hasOwn(all, value.assistant.id)
        ? all
        : { ...all, [value.assistant.id]: value.assistant.draft },
    );
  };
  const refresh = async () => {
    const b = await bootstrap();
    setBoot(b);
    return b;
  };
  useEffect(() => {
    let live = true;
    void signedIn()
      .then(async (ok) => {
        if (!live) return;
        setSession(ok);
        if (ok)
          await refresh().catch((e) => {
            if (live) setError(e.message);
          });
      })
      .catch(() => {
        if (live) {
          setSession(false);
        }
      });
    let unsubscribe: (() => void) | undefined;
    void cloud()
      .then((app) => {
        if (!live) return;
        const { data } = app.auth.onAuthStateChange((event) => {
          if (event === "SIGNED_OUT") {
            setSession(false);
            setThreads({});
            setDrafts({});
            setAttachments({});
            setBoot({ assistants: [], preferences: {}, memories: [], connections: [] });
            setPanel(null);
            navigate("/");
          }
        });
        unsubscribe = () => data.subscription.unsubscribe();
      })
      .catch(() => {
        if (live) setSession(false);
      });
    return () => {
      live = false;
      unsubscribe?.();
    };
  }, []);
  useEffect(() => {
    if (!session || !id) return;
    let live = true;
    setLoadingId(id);
    setError("");
    void call("state", { assistantId: id })
      .then((value) => {
        if (live) acceptThread(value);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoadingId(null);
      });
    return () => {
      live = false;
    };
  }, [id, session]);
  useEventListener(window, "focus", () => {
    if (session && (boot.review || boot.localRunner))
      void refresh().catch((e) => setError(e.message));
    if (session && id && document.visibilityState === "visible")
      void call("state", { assistantId: id })
        .then(acceptThread)
        .catch((e) => setError(e.message));
  });
  useEffect(() => {
    const local = boot.connections.some(
      (c) => c.settings.execution === "local" && c.assistant_ids.includes(id),
    );
    if (!session || (!boot.bridgeTicket && !boot.localCodex?.ready) || !local) return;
    const events = new EventSource(
      boot.localCodex?.ready
        ? "/soulmate-runtime/events"
        : `/soulmate-runtime/events?ticket=${encodeURIComponent(boot.bridgeTicket || "")}`,
    );
    const update = () => {
      if (id)
        void call("state", { assistantId: id })
          .then(acceptThread)
          .catch((e) => setError(e.message));
    };
    events.onmessage = update;
    events.onopen = update;
    const payload = boot.bridgeTicket?.split(".")[0] || "";
    let expires = 0;
    try {
      expires = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))).expires;
    } catch {
      expires = 0;
    }
    events.onerror = () => {
      if (boot.localCodex?.ready) {
        events.close();
        void reconnectLocalRuntime()
          .then(setBoot)
          .catch((e) => setError(e.message));
        return;
      }
      if (expires && Date.now() >= expires) {
        events.close();
        void bootstrap()
          .then(setBoot)
          .catch((e) => setError(e.message));
      }
    };
    return () => events.close();
  }, [session, boot.bridgeTicket, boot.localCodex?.ready, boot.connections, id]);
  useEffect(() => {
    const node = chatScroll.current;
    if (node) node.scrollTop = positions.current[id] ?? node.scrollHeight;
  }, [id, location.pathname, loadingId]);
  useEffect(() => {
    if (chatScroll.current && thread)
      chatScroll.current.scrollTop = chatScroll.current.scrollHeight;
  }, [thread?.messages.length]);
  useEffect(() => {
    document.documentElement.dataset.soulmate = "true";
    const pref = boot.preferences.appearance;
    document.documentElement.classList.toggle(
      "sm-dark",
      pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches),
    );
  }, [boot.preferences.appearance]);
  const saveDraft = (assistantId: string) => {
    if (!assistantId || !session || sending.current.has(assistantId)) return;
    const text = draftRef.current[assistantId] || "";
    if (queuedDrafts.current[assistantId] === text) return;
    queuedDrafts.current[assistantId] = text;
    draftJobs.current[assistantId] = (draftJobs.current[assistantId] || Promise.resolve())
      .then(() => call("draft", { assistantId, text }))
      .catch((e) => {
        if (queuedDrafts.current[assistantId] === text) delete queuedDrafts.current[assistantId];
        setError(e.message);
      });
  };
  const goAssistant = (assistant: Assistant, returning = false) => {
    saveDraft(id);
    setSidebar(false);
    setPanel(null);
    void call("preferences", { lastAssistant: assistant.id }).catch((e) => setError(e.message));
    navigate(`/${returning ? "return" : "chat"}/${assistant.id}`);
  };
  const enter = () => {
    setError("");
    if (!session) {
      setLoginAfter("/new");
      navigate("/login");
      return;
    }
    startAction.run(async (client) => {
      const b = await client.bootstrap();
      setBoot(b);
      const previous =
        b.assistants.find((a) => a.id === b.preferences.lastAssistant) || b.assistants[0];
      if (previous) goAssistant(previous, true);
      else navigate("/new");
    });
  };
  const create = (role: Role) => {
    if (busy) return;
    setError("");
    setCreatingRole(role);
    startAction.run(async (client) => {
      if (boot.credit && !boot.credit.charter_accepted) {
        if (!charterChecked) {
          setCreatingRole(null);
          throw new Error("请先阅读并勾选同意《安家社区公约》。");
        }
        const accepted = await client.call<{ credit: Bootstrap["credit"] }>("acceptCharter", {
          version: COMMUNITY_CHARTER.version,
          agreed: true,
        });
        setBoot((all) => ({ ...all, credit: accepted.credit }));
      }
      const value = await client.call("createAssistant", { role });
      acceptThread(value);
      await refresh();
      navigate(`/chat/${value.assistant.id}`);
      setCreatingRole(null);
    });
  };
  const send = () => {
    if (!thread || sending.current.has(id) || (!drafts[id]?.trim() && !attachments[id]?.length))
      return;
    const assistantId = id,
      text = draftRef.current[id] || "",
      assets = (attachments[id] || []).map((a) => a.id);
    setError("");
    turnAction.run(async (client) => {
      sending.current.add(assistantId);
      try {
        setBoot(await client.bootstrap());
        await draftJobs.current[assistantId];
        const value = await client.call("send", { assistantId, text, assets });
        acceptThread(value);
        setDrafts((all) => ({
          ...all,
          [assistantId]: all[assistantId] === text ? "" : all[assistantId] || "",
        }));
        setAttachments((all) => ({
          ...all,
          [assistantId]: (all[assistantId] || []).filter((a) => !assets.includes(a.id)),
        }));
      } finally {
        sending.current.delete(assistantId);
      }
    });
  };
  const retry = (runId: string) =>
    turnAction.run(async (client) => {
      setBoot(await client.bootstrap());
      acceptThread(await client.call("retryRun", { assistantId: id, runId }));
    });
  const open = (value: Panel) => {
    saveDraft(id);
    if (chatScroll.current) positions.current[id] = chatScroll.current.scrollTop;
    setPanel(value);
  };
  const isHome = location.pathname === "/",
    isLogin = location.pathname === "/login",
    isNew = location.pathname === "/new",
    returning = location.pathname.startsWith("/return/");
  const liveRun = thread?.runs.find((r) => r.status === "pending" || r.status === "running");
  return (
    <div className="sm-app">
      {isHome ? (
        <>
          <HomeMap enter={() => void enter()} />
          {busy && (
            <div className="sm-home-loading" role="status">
              <LoaderCircle className="sm-spin" />
              {t`正在恢复你的安家事项`}
            </div>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            className={`sm-sidebar-backdrop ${sidebar ? "is-open" : ""}`}
            aria-label={t`收起侧栏`}
            onClick={() => setSidebar(false)}
          />
          <aside className={`sm-sidebar ${sidebar ? "is-open" : ""}`} aria-label={t`AI助理导航`}>
            <button
              type="button"
              className="sm-wordmark"
              onClick={() => {
                saveDraft(id);
                setSidebar(false);
                navigate("/");
              }}
            >
              Soulmate<span>{t`智能体地图`}</span>
            </button>
            <Button
              variant="outline"
              size="lg"
              className="sm-new"
              onClick={() => {
                saveDraft(id);
                setSidebar(false);
                setPanel(null);
                setError("");
                navigate(session ? "/new" : "/login");
              }}
            >
              <Plus />
              {t`新增AI助理`}
            </Button>
            <div className="sm-assistant-list">
              {boot.assistants.map((a) => (
                <button
                  type="button"
                  key={a.id}
                  className={`sm-assistant ${a.id === id ? "is-current" : ""}`}
                  onClick={() => goAssistant(a)}
                >
                  <span className="sm-avatar">
                    <img src={elephant} alt="" />
                  </span>
                  <span>
                    <strong>{a.name}</strong>
                    <small>{roleName(a.role)}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="sm-other-domains">
              {(
                [
                  [Camera, t`二手数码`],
                  [Sofa, t`二手家具`],
                  [Mountain, t`运动户外`],
                  [CarFront, t`二手车`],
                ] as const
              ).map(([Icon, label]) => (
                <div key={String(label)} aria-disabled="true" title={t`暂未开通`}>
                  {typeof Icon !== "string" && <Icon size={18} />}
                  <span>{String(label)}</span>
                </div>
              ))}
            </div>
            <footer>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label={t`连接`}
                onClick={() => {
                  setSidebar(false);
                  open({ kind: "connections" });
                }}
              >
                <Plug />
              </Button>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label={t`我的`}
                onClick={() => {
                  setSidebar(false);
                  open({ kind: "my" });
                }}
              >
                <UserRound />
              </Button>
            </footer>
          </aside>
          <main className="sm-main" inert={narrow && sidebar}>
            <header className="sm-topbar">
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label={t`展开侧栏`}
                onClick={() => setSidebar(true)}
              >
                <Menu />
              </Button>
              <button
                type="button"
                className="sm-current-title"
                onClick={() => thread && open({ kind: "progress" })}
              >
                {active ? (
                  <>
                    <strong>{active.name}</strong>
                    <span>
                      <Facts values={[t`安家小安`, roleName(active.role)]} />
                    </span>
                  </>
                ) : (
                  <strong>{isNew ? t`新增AI助理` : t`安家`}</strong>
                )}
              </button>
              {active ? (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={t`事项进展`}
                  onClick={() => open({ kind: "progress" })}
                >
                  <Ellipsis />
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={t`返回首页`}
                  onClick={() => navigate("/")}
                >
                  <X />
                </Button>
              )}
            </header>
            {isLogin ? (
              <Login
                after={loginAfter}
                onLogin={async () => {
                  setSession(true);
                  const b = await refresh();
                  const a =
                    b.assistants.find((a) => a.id === b.preferences.lastAssistant) ||
                    b.assistants[0];
                  if (a) goAssistant(a, true);
                  else navigate(loginAfter);
                }}
              />
            ) : !session ? (
              <div className="sm-empty">
                <img src={elephant} alt="" />
                <h1>{t`和小安一起，慢慢安家`}</h1>
                <Button
                  size="lg"
                  onClick={() => {
                    setLoginAfter(location.pathname);
                    navigate("/login");
                  }}
                >{t`登录并继续`}</Button>
              </div>
            ) : isNew ? (
              <section className="sm-identity">
                <img src={elephant} alt="" />
                <p className="sm-eyebrow">
                  <Facts values={[t`安家`, t`新的开始`]} />
                </p>
                <h1>{t`这一次，你想做什么？`}</h1>
                <p>{t`每位小安，专心陪你处理一件安家的事。`}</p>
                {boot.credit && !boot.credit.charter_accepted && (
                  <div className="sm-charter-card sm-charter-onboarding">
                    <h3>{COMMUNITY_CHARTER.title}</h3>
                    <p className="sm-muted">{COMMUNITY_CHARTER.subtitle}</p>
                    <ol className="sm-charter-list">
                      {COMMUNITY_CHARTER.rules.map((r) => (
                        <li key={r.index}>
                          <strong>{r.title}</strong>
                          <span>{r.detail}</span>
                        </li>
                      ))}
                    </ol>
                    <p className="sm-muted">{COMMUNITY_CHARTER.paymentRule}</p>
                    <label className="sm-check">
                      <input
                        type="checkbox"
                        checked={charterChecked}
                        onChange={(e) => setCharterChecked(e.target.checked)}
                        disabled={busy}
                      />
                      {t`我已阅读并同意遵守《安家社区公约》（初始 80 分，全角色共用）`}
                    </label>
                  </div>
                )}
                <div>
                  {(
                    [
                      { role: "buyer", title: t`我要买房`, desc: t`说说找房条件，查看匹配房源` },
                      { role: "seller", title: t`我要卖房`, desc: t`梳理房屋信息，安心推进出售` },
                      { role: "broker", title: t`我是经纪人`, desc: t`登记服务资料，查看审核进度` },
                    ] as const
                  ).map((item) => (
                    <button
                      type="button"
                      key={item.role}
                      disabled={
                        busy || (!!boot.credit && !boot.credit.charter_accepted && !charterChecked)
                      }
                      onClick={() => void create(item.role)}
                    >
                      <span>
                        <strong>{item.title}</strong>
                        <small>{item.desc}</small>
                      </span>
                      {busy && creatingRole === item.role ? (
                        <LoaderCircle className="sm-spin" />
                      ) : (
                        <ChevronRight />
                      )}
                    </button>
                  ))}
                </div>
                {creatingRole && !busy && error && (
                  <Button
                    variant="outline"
                    onClick={() => void create(creatingRole)}
                  >{t`重新创建`}</Button>
                )}
              </section>
            ) : loadingId && !thread ? (
              <div className="sm-empty" role="status">
                <LoaderCircle className="sm-spin" />
                {t`正在整理上次的进展`}
              </div>
            ) : thread && returning ? (
              <section className="sm-return">
                <img src={elephant} alt="" />
                <p className="sm-eyebrow">
                  <Facts values={[t`安家小安`, roleName(thread.assistant.role)]} />
                </p>
                <h1>{t`欢迎回来，接着聊。`}</h1>
                <p>{thread.assistant.name}</p>
                <div className="sm-summary">
                  <button
                    type="button"
                    onClick={() =>
                      open({ kind: thread.assistant.role === "buyer" ? "demand" : "progress" })
                    }
                  >
                    <span>
                      <small>{t`我们已经聊到`}</small>
                      <strong>
                        <Facts
                          values={Object.values(
                            thread.assistant.role === "buyer" && profile
                              ? profile.fields
                              : thread.assistant.facts,
                          )}
                          empty={
                            thread.journeys.cases[0]?.title ||
                            thread.business.list?.[0]?.title ||
                            t`还在了解你的安家期待`
                          }
                        />
                      </strong>
                    </span>
                    <ChevronRight />
                  </button>
                  <button type="button" onClick={() => open({ kind: "progress" })}>
                    <span>
                      <small>{t`事项进展`}</small>
                      <strong>
                        {thread.journeys.cases.length
                          ? t`有 ${thread.journeys.cases.length} 件事项可以继续查看`
                          : t`从上次的对话继续`}
                      </strong>
                    </span>
                    <ChevronRight />
                  </button>
                </div>
                <Button size="xl" onClick={() => navigate(`/chat/${id}`)}>
                  {t`继续和小安聊`}
                  <ChevronRight />
                </Button>
              </section>
            ) : thread ? (
              <>
                <div
                  className="sm-chat"
                  ref={chatScroll}
                  onScroll={(event) => {
                    positions.current[id] = event.currentTarget.scrollTop;
                  }}
                >
                  <div className="sm-thread-intro">
                    <img src={elephant} alt="" />
                    <p>{t`小安，陪你一起安家。`}</p>
                  </div>
                  {thread.messages.map((m) => (
                    <article key={m.id} className={`sm-message sm-message-${m.kind}`}>
                      {m.kind === "assistant" && (
                        <span className="sm-message-author">{t`小安`}</span>
                      )}
                      {m.kind === "assistant" ? (
                        <ChatMarkdown>{m.body}</ChatMarkdown>
                      ) : (
                        <p>{m.body}</p>
                      )}
                      {m.kind === "user" &&
                        m.parts.map((part) => {
                          const asset = thread.assets.find((a) => a.id === part);
                          return asset ? (
                            <button
                              type="button"
                              key={asset.id}
                              className="sm-asset"
                              onClick={() => {
                                void assetLink(id, asset.id)
                                  .then((url) => window.open(url, "_blank", "noopener"))
                                  .catch((e) => setError(e.message));
                              }}
                            >
                              <Paperclip size={14} />
                              {asset.name}
                            </button>
                          ) : null;
                        })}
                      {m.kind === "event" && (
                        <Button size="sm" variant="text" onClick={() => open({ kind: "progress" })}>
                          {t`查看详情`}
                          <ChevronRight />
                        </Button>
                      )}
                    </article>
                  ))}
                  <AgentActivity
                    thread={thread}
                    update={acceptThread}
                    updateBoot={setBoot}
                    onError={setError}
                  />
                  <div className="sm-chat-cards">
                    {thread.assistant.role === "buyer" && thread.business.demand && profile && (
                      <button
                        type="button"
                        onClick={() =>
                          open({ kind: profile.fields.city ? "properties" : "demand" })
                        }
                      >
                        <span>
                          <small>
                            {profile.change ? t`我的购房需求 · 修改仅自己可见` : t`我的购房需求`}
                          </small>
                          <strong>
                            <Facts values={[profile.location, profile.criteria]} />
                          </strong>
                          {profile.fields.city && <small>{t`查看匹配房源`}</small>}
                        </span>
                        <ChevronRight />
                      </button>
                    )}
                    {thread.assistant.role === "seller" &&
                      !!(
                        home ||
                        thread.business.list?.length ||
                        thread.business.questions?.length
                      ) && (
                        <button type="button" onClick={() => open({ kind: "seller" })}>
                          <span>
                            <small>{t`我的房屋`}</small>
                            <strong>
                              {home?.title || thread.business.list?.[0]?.title || t`房屋咨询`}
                            </strong>
                          </span>
                          <ChevronRight />
                        </button>
                      )}
                    {thread.assistant.role === "broker" && profile?.started && (
                      <button type="button" onClick={() => open({ kind: "broker" })}>
                        <span>
                          <small>{profile.serviceLocation || t`我的服务资料`}</small>
                          <strong>
                            {{
                              pending: t`服务资料审核中`,
                              approved: t`服务资料已通过`,
                              returned: t`服务资料待补正`,
                              suspended: t`经纪服务已暂停`,
                            }[thread.business.broker?.status || ""] || t`完善服务资料`}
                          </strong>
                          {thread.business.broker?.review_note && (
                            <small>{thread.business.broker.review_note}</small>
                          )}
                        </span>
                        <ChevronRight />
                      </button>
                    )}
                    {thread.journeys.cases.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        onClick={() => open({ kind: "case", id: c.id })}
                      >
                        <span>
                          <small>{c.status === "completed" ? t`已完成` : t`安家事项`}</small>
                          <strong>{c.title}</strong>
                          {c.messages.slice(-1).map((m) => (
                            <small key={m.id}>{m.body.slice(0, 140)}</small>
                          ))}
                        </span>
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                  {answering && (
                    <p role="status" className="sm-thinking">
                      <LoaderCircle className="sm-spin" size={16} />
                      {t`小安正在想`}
                    </p>
                  )}
                  {thread.runs
                    .filter(
                      (r) =>
                        r.status === "failed" ||
                        r.status === "cancelled" ||
                        (r.status === "running" &&
                          r.lease_until &&
                          Date.parse(r.lease_until) < Date.now()),
                    )
                    .slice(0, 1)
                    .map((r) => (
                      <div className="sm-run-error" key={r.id}>
                        <p>{r.error || t`上次回复暂未完成`}</p>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!!answering}
                          onClick={() => void retry(r.id)}
                        >{t`重试回复`}</Button>
                      </div>
                    ))}
                </div>
                <div className="sm-composer-area">
                  {(attachments[id] || []).length > 0 && (
                    <div className="sm-attachments">
                      {(attachments[id] || []).map((a) => (
                        <span key={a.id}>
                          <Paperclip size={12} />
                          {a.name}
                          <button
                            type="button"
                            aria-label={t`移除素材`}
                            onClick={() =>
                              setAttachments((all) => ({
                                ...all,
                                [id]: (all[id] || []).filter((x) => x.id !== a.id),
                              }))
                            }
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <form
                    className="sm-composer"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void send();
                    }}
                  >
                    <input
                      hidden
                      type="file"
                      ref={inputFile}
                      accept="image/jpeg,image/png,image/webp,application/pdf,text/plain"
                      multiple
                      onChange={async (event) => {
                        const files = [...(event.target.files || [])];
                        event.target.value = "";
                        const assistantId = id;
                        if (files.length + (attachments[id]?.length || 0) > 8) {
                          setError(t`每条消息最多添加 8 份素材。`);
                          return;
                        }
                        materialAction.run(async (client) => {
                          for (const file of files) {
                            const asset = await client.upload(assistantId, file);
                            setAttachments((all) => ({
                              ...all,
                              [assistantId]: [...(all[assistantId] || []), asset],
                            }));
                          }
                        });
                      }}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon-lg"
                      aria-label={t`添加图片或文件`}
                      disabled={busy}
                      onClick={() => inputFile.current?.click()}
                    >
                      {busy ? <LoaderCircle className="sm-spin" /> : <Plus />}
                    </Button>
                    <Textarea
                      aria-label={t`向小安提问`}
                      placeholder={t`向小安提问`}
                      value={drafts[id] || ""}
                      maxLength={6000}
                      onChange={(event) =>
                        setDrafts((all) => ({ ...all, [id]: event.target.value }))
                      }
                      onBlur={() => saveDraft(id)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          void send();
                        }
                      }}
                    />
                    <Button
                      type="submit"
                      size="icon-lg"
                      disabled={
                        !!answering || busy || (!drafts[id]?.trim() && !attachments[id]?.length)
                      }
                      aria-label={t`发送消息`}
                    >
                      <ArrowUp />
                    </Button>
                  </form>
                  {liveRun && !answering && (
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() =>
                        void call("cancelRun", { assistantId: id, runId: liveRun.id })
                          .then(acceptThread)
                          .catch((e) => setError(e.message))
                      }
                    >{t`停止上次回复`}</Button>
                  )}
                </div>
              </>
            ) : (
              <div className="sm-empty">
                <p>{t`暂时无法打开这位助理。`}</p>
                <Button onClick={() => navigate("/new")}>{t`新增AI助理`}</Button>
              </div>
            )}
          </main>
        </>
      )}
      {error && (
        <div className="sm-error-banner" role="alert">
          <span>{error}</span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t`关闭提示`}
            onClick={() => setError("")}
          >
            <X size={16} />
          </Button>
        </div>
      )}
      <DetailPages
        panel={panel}
        close={() => setPanel(null)}
        open={setPanel}
        thread={thread}
        boot={boot}
        updateThread={acceptThread}
        updateBoot={setBoot}
        onError={setError}
      />
    </div>
  );
}
export function Login({ onLogin }: { after: string; onLogin: () => Promise<void> }) {
  const { t } = useLingui();
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState("");
  const loginAction = useCloudAction("login", setError);
  const busy = loginAction.pending;
  return (
    <section className="sm-login">
      <img src={elephant} alt="" />
      <h1>{t`欢迎来到安家`}</h1>
      <p>{t`登录后，接着和你的小安聊。`}</p>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setError("");
          loginAction.run(async (client) => {
            await client.login(username, password);
            setPassword("");
            await onLogin();
          });
        }}
      >
        <label htmlFor="sm-login-username">
          {t`账号`}
          <Input
            id="sm-login-username"
            autoComplete="username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            size="lg"
          />
        </label>
        <label htmlFor="sm-login-password">
          {t`密码`}
          <Input
            type="password"
            id="sm-login-password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            size="lg"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <Button size="lg" type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="sm-spin" /> : t`登录`}
        </Button>
      </form>
      <p className="sm-muted">{t`账号开通与密码重置，请联系安家管理员。`}</p>
    </section>
  );
}
