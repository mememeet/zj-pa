import { useLingui } from "@lingui/react/macro";
import type { SystemMessageItem, SystemMessagesResponse } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useEventListener } from "../../lib/use-event-listener";
import { call } from "./client";
import type { Panel } from "./DetailPages";
import { Facts } from "./Facts";
import type { Bootstrap, Thread } from "./types";
import type { CloudClient } from "./use-cloud-action";

interface Props {
  boot: Bootstrap;
  thread?: Thread;
  updateBoot: (value: Bootstrap) => void;
  updateThread: (value: Thread) => void;
  busy: boolean;
  run: (action: (client: CloudClient) => Promise<void>) => void;
  open: (panel: Panel) => void;
  close: () => void;
}

export function SystemMessages({
  boot,
  thread,
  updateBoot,
  updateThread,
  run,
  busy,
  open,
  close,
}: Props) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [box, setBox] = useState<SystemMessagesResponse>();
  const [notice, setNotice] = useState("");
  const version = useRef(0);
  const apply = (next: SystemMessagesResponse) => {
    setBox(next);
    updateBoot({
      ...boot,
      system_messages: {
        unread_count: next.unread_count,
        latest_unread: next.latest_unread ?? next.items.find((m) => !m.read_at) ?? null,
      },
    });
  };
  const refresh = async () => {
    if (busy) return;
    const token = ++version.current;
    setNotice("");
    try {
      const result = await call<SystemMessagesResponse>("systemMessages");
      if (version.current === token) apply(result);
    } catch {
      if (version.current === token) {
        setBox(undefined);
        setNotice(t`暂时无法读取消息，请重试。`);
      }
    }
  };
  useEffect(() => {
    void refresh();
    return () => {
      version.current++;
    };
  }, [boot.signalKey, thread?.assistant.id]);
  useEventListener(window, "focus", () => void refresh());
  useEventListener(window, "online", () => void refresh());
  const mark = (id?: string, follow = false) => {
    const token = ++version.current;
    setNotice("");
    run(async (client) => {
      const next = await client.call<SystemMessagesResponse>(
        "markSystemMessagesRead",
        id ? { id } : { all: true },
      );
      if (version.current !== token) return;
      apply(next);
      if (!follow) return;
      const item = next.opened === undefined ? next.items.find((x) => x.id === id) : next.opened;
      if (!item) {
        setNotice(t`事项已处理或授权已失效。`);
        return;
      }
      if (item.category === "credit" || item.category === "charter") {
        open({ kind: "credit" });
        return;
      }
      const target = item.target;
      if (!target || target.kind === "credit") return;
      let state = thread;
      if (target.assistantId) {
        state = await client.call<Thread>("state", { assistantId: target.assistantId });
        if (version.current !== token) return;
        updateThread(state);
        if (thread?.assistant.id !== target.assistantId)
          navigate(`/chat/${encodeURIComponent(target.assistantId)}`);
      }
      const caseId = target.kind === "case" ? target.id : target.caseId;
      if (caseId && state?.journeys.cases.some((c) => c.id === caseId))
        open({ kind: "case", id: caseId });
      else if (target.kind === "chat") close();
      else if (
        target.kind === "case" ||
        target.kind === "broker_match" ||
        target.kind === "direct_connect"
      )
        setNotice(t`请在小程序中打开对应会话查看最新事项。`);
      else open({ kind: target.kind, id: target.id });
    });
  };
  const label = (item: SystemMessageItem) => {
    if (item.category === "credit" || item.category === "charter") return t`信用明细`;
    if (item.target?.appointmentId) return t`查看预约`;
    if (item.event_code.startsWith("deal_")) return t`查看交易`;
    return t`查看事项`;
  };
  return (
    <>
      <div className="sm-actions">
        <Button
          variant="text"
          size="sm"
          disabled={busy}
          onClick={() => void refresh()}
        >{t`刷新`}</Button>
        {!!box?.unread_count && (
          <Button
            variant="text"
            size="sm"
            disabled={busy}
            onClick={() => mark()}
          >{t`全部标为已读`}</Button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {box && !box.items.length && <p>{t`暂无系统消息。`}</p>}
      {box?.items.map((msg) => (
        <article key={msg.id} className="sm-fact">
          <small>
            <Facts
              values={[
                msg.read_at
                  ? t`已读`
                  : msg.priority === "urgent"
                    ? t`优先处理`
                    : msg.priority === "action"
                      ? t`待我处理`
                      : t`未读`,
                new Date(msg.created_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
              ]}
            />
          </small>
          <h3>{msg.title}</h3>
          <p>{msg.body}</p>
          {(msg.target || msg.category === "credit" || msg.category === "charter") && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => mark(msg.id, true)}>
              {label(msg)}
            </Button>
          )}
          {!msg.read_at && (
            <Button
              size="sm"
              variant="text"
              disabled={busy}
              onClick={() => mark(msg.id)}
            >{t`标为已读`}</Button>
          )}
        </article>
      ))}
    </>
  );
}
