import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { MandateCommand, MandatePanel } from "@rakazo/contracts/soulmate-client";
import {
  brokerMandate,
  exclusiveFacts,
  mandateFacts,
  mandateListing,
  mandateStatus,
  pastMandate,
  principalMandate,
  respondToMandate,
} from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import { cloudClient } from "./client";
import type { ActionForm, Panel } from "./DetailPages";
import { Facts } from "./Facts";
import type { Listing, Thread } from "./types";
import type { CloudClient } from "./use-cloud-action";
import "./mandate-panel.css";

type Props = {
  current: Panel | null;
  thread?: Thread;
  busy: boolean;
  board: unknown[];
  setForm: (form: ActionForm | null) => void;
  updateThread: (value: Thread) => void;
  open: (panel: Panel) => void;
};

function readMandates(client: Pick<CloudClient, "call">, assistantId: string) {
  return client.call<MandatePanel>("mandates", { assistantId, action: "list" });
}

export async function checkMandateListing(client: CloudClient, thread: Thread, listing: Listing) {
  const latest = await readMandates(client, thread.assistant.id);
  const demand = thread.business.demand;
  return (
    demand &&
    mandateListing(latest, demand, `published:${listing.id}`)?.revision === listing.revision
  );
}

// Re-read once at the nearest deadline. Only the server decides whether the round expired.
function nextExpiry(data: MandatePanel) {
  const now = Date.now();
  const deadlines = [
    ...data.sources.map((s) => s.assignment?.exclusive),
    ...data.work.map((item) => item.exclusive),
    ...(data.history || []).map((item) => item.exclusive),
  ].flatMap((e) => (e?.status === "active" && e.expiresAt ? [Date.parse(e.expiresAt) - now] : []));
  const delay = Math.min(...deadlines.filter((ms) => ms > 0));
  return delay < 2147483000 ? delay + 100 : null;
}

function useMandateData(thread?: Thread, replyId?: string) {
  const [result, setResult] = useState<{
    thread: Thread;
    replyId?: string;
    data?: MandatePanel;
    delay?: number | null;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!thread) return;
    let live = true;
    void readMandates(cloudClient, thread.assistant.id).then(
      (data) => {
        if (live) setResult({ thread, replyId, data, delay: nextExpiry(data) });
      },
      () => {
        if (live) setResult({ thread, replyId });
      },
    );
    return () => {
      live = false;
    };
  }, [thread, replyId, attempt]);
  const current =
    result && result.thread === thread && result.replyId === replyId ? result : undefined;
  const retry = () => {
    setResult(undefined);
    setAttempt((n) => n + 1);
  };
  useTimeout(retry, current?.delay ?? null, current);
  return { result: current, retry };
}

// One read per sheet, even when the seller has multiple listings.
export function useMandateSection({
  current,
  thread,
  busy,
  board,
  setForm,
  updateThread,
  open,
}: Props) {
  const { t } = useLingui();
  const role = thread?.assistant.role;
  const demand = thread?.business.demand;
  const kind = current?.kind;
  const enabled =
    (role === "buyer" &&
      demand &&
      (kind === "demand" || (kind === "listing" && current?.fromMandate))) ||
    (role === "seller" && kind === "seller" && thread?.business.list?.length) ||
    (role === "broker" && kind === "broker" && thread?.business.broker?.status === "approved");
  const { result, retry } = useMandateData(
    enabled ? thread : undefined,
    current?.fromMandate ? current.id : undefined,
  );
  if (!enabled || !thread) return {};
  const assistantId = thread.assistant.id;
  const data = result?.data;
  if (!data)
    return {
      section: result ? (
        <p role="alert">
          {t`暂时无法读取经纪授权。`}{" "}
          <Button size="sm" variant="text" onClick={retry}>{t`重试`}</Button>
        </p>
      ) : (
        <p role="status" className="sm-muted">{t`正在读取经纪授权`}</p>
      ),
    };
  if (kind === "listing" && demand && current?.id) {
    const reply = mandateListing(data, demand, current.id);
    return { reply, section: !reply && <p>{t`这套房源的回应已失效。`}</p> };
  }

  const save =
    (
      op: "mandates" | "sellerMarket",
      input: (values: Record<string, string>) => Record<string, unknown>,
    ): ActionForm["submit"] =>
    async (values, client) => {
      await client.call(op, input(values));
      updateThread(await client.call<Thread>("state", { assistantId }));
      setForm(null);
    };
  const actions = (commands: MandateCommand[]) =>
    commands.length > 0 && (
      <div className="sm-actions">
        {commands.map((cmd) => (
          <Button
            key={cmd.key}
            variant={
              cmd.destructive
                ? "destructive-secondary"
                : cmd.action === "accept" || cmd.action === "grant"
                  ? "default"
                  : cmd.action === "recommendations"
                    ? "text"
                    : "secondary"
            }
            disabled={busy}
            onClick={() =>
              setForm({
                key: cmd.key,
                title: cmd.label,
                fields: cmd.fields,
                consent: cmd.consent,
                submit: save("mandates", (values) => cmd.input(assistantId, values)),
              })
            }
          >
            {cmd.label}
          </Button>
        ))}
      </div>
    );
  const service = (exclusive: Parameters<typeof exclusiveFacts>[0]) => {
    const values = exclusiveFacts(exclusive);
    return (
      values.length > 0 && (
        <p className="sm-mandate-status">
          <Facts values={values} />
        </p>
      )
    );
  };
  const principal = (source: MandatePanel["sources"][number]) => {
    const model = principalMandate(source);
    return (
      <div className="sm-mandate" key={source.source}>
        {source.assignment ? (
          <>
            <p>
              <Facts values={[source.assignment.name, mandateStatus(source.assignment)]} />
            </p>
            {service(source.assignment.exclusive)}
            {source.assignment.status === "prepared" && (
              <p>
                <Facts values={mandateFacts(source.summary, source.assignment.focus)} />
              </p>
            )}
          </>
        ) : (
          model.caption && <p>{model.caption}</p>
        )}
        {!model.caption && !source.brokers.length && source.kind === "buyer" && (
          <p>{t`暂无已审核的同城经纪人。`}</p>
        )}
        {actions(model.actions)}
        {source.responses.map((response) => (
          <div key={response.source}>
            <p>
              <Facts values={[t`卖家回应`, ...mandateFacts(response.summary)]} />
            </p>
            <Button
              variant="text"
              size="sm"
              onClick={() =>
                open({ kind: "listing", id: `published:${response.source}`, fromMandate: true })
              }
            >
              {t`查看房源`}
            </Button>
          </div>
        ))}
      </div>
    );
  };
  const history = (data.history || []).map((item) => {
    const broker = role === "broker";
    const listing = thread.business.list?.find((l) => l.id === item.source);
    if (!broker && !listing && item.source !== demand?.id) return null;
    const label = listing?.title || (item.kind === "buyer" ? t`找房需求` : t`挂牌房源`);
    return (
      <div key={item.id} className="sm-mandate">
        <strong>
          <Facts values={[label, t`原委托`]} />
        </strong>
        {service(item.exclusive)}
        {actions(pastMandate(item, broker, label))}
      </div>
    );
  });
  if (role === "seller") {
    return {
      forListing(l: Listing) {
        if (l.status !== "published") return null;
        const source = data.sources.find((s) => s.source === l.id && s.revision === l.revision);
        const visible = l.brokerVisible;
        const title = visible ? t`撤回经纪人可见授权` : t`允许经纪人查看`;
        return (
          <div className="sm-mandate">
            <Button
              size="sm"
              variant="text"
              disabled={busy}
              onClick={() =>
                setForm({
                  key: `visibility:${l.id}:${l.revision}:${l.consentVersion}`,
                  title,
                  fields: [],
                  consent: visible
                    ? t`我确认撤回「${l.title}」的经纪人可见授权，原授权下的委托和专属服务将失效。`
                    : t`我同意同城已审核经纪人查看「${l.title}」的挂牌摘要。代卖需另行委托。`,
                  submit: save("sellerMarket", () => ({
                    assistantId,
                    action: "visibility",
                    listing: l.id,
                    revision: l.revision,
                    consentVersion: l.consentVersion ?? 0,
                    brokerVisible: !visible,
                  })),
                })
              }
            >
              {title}
            </Button>
            {source && principal(source)}
          </div>
        );
      },
      section: (
        <>
          {history}
          {data.requests.length > 0 && <h2>{t`同城找房需求`}</h2>}
          {data.requests.map((request) => {
            const { respond } = respondToMandate(request);
            return (
              <div key={request.id} className="sm-mandate">
                <p>
                  <Facts
                    values={[...mandateFacts(request.summary, request.focus), t`经纪人代发`]}
                  />
                </p>
                {actions([respond])}
              </div>
            );
          })}
        </>
      ),
    };
  }
  if (role === "buyer") {
    const source = data.sources.find(
      (s) => s.source === demand?.id && s.revision === demand.revision,
    );
    return {
      section: (
        <>
          {source && (
            <section className="sm-detail-section">
              <h2>{t`定向委托`}</h2>
              {principal(source)}
            </section>
          )}
          {history}
        </>
      ),
    };
  }
  return {
    section: (
      <>
        {data.work.map((item) => {
          const model = brokerMandate(item);
          return (
            <div key={item.id} className="sm-memory sm-mandate">
              <h2>
                <Facts
                  values={[item.kind === "buyer" ? t`代买` : t`代卖`, t`客户 ${item.client}`]}
                />
              </h2>
              <p>
                <Facts values={[...mandateFacts(item.summary, item.focus), mandateStatus(item)]} />
              </p>
              {service(item.exclusive)}
              {actions(model.actions)}
            </div>
          );
        })}
        {history}
        {!!data.market?.length && <h2>{t`同城卖家开放的房源`}</h2>}
        {data.market?.map((home, i) => (
          <p key={i}>
            <Facts values={[...mandateFacts(home), t`仅供查看`]} />
          </p>
        ))}
        {!data.work.length && !data.market?.length && !history.length && !board.length && (
          <p>{t`暂时没有可跟进的授权需求。`}</p>
        )}
      </>
    ),
  };
}
