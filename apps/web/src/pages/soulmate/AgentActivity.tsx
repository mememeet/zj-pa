import { useLingui } from "@lingui/react/macro";
import { Button, Dialog, DialogContent, DialogTitle } from "@rakazo/ui-web";
import { ChevronRight, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import type { Bootstrap, Proposal, Thread } from "./types";
import { useCloudAction } from "./use-cloud-action";

const tools: Record<string, string> = {
  inspect_anjia: "核对安家进展",
  read_case: "查看事项",
  describe_action: "核对操作要求",
  find_properties: "查找房源",
  read_property: "查看房源资料",
  read_material: "读取素材",
  propose_action: "整理待确认事项",
  propose_memory: "整理私人记忆",
  read_authorized_context: "核对已授权资料",
  search_authorized_candidates: "查看授权候选",
};
export function AgentActivity({
  thread,
  update,
  updateBoot,
  onError,
}: {
  thread: Thread;
  update: (t: Thread) => void;
  updateBoot: (b: Bootstrap) => void;
  onError: (s: string) => void;
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<Proposal | null>(null),
    [agreed, setAgreed] = useState(false);
  const action = useCloudAction(`agent:${thread.assistant.id}`, onError);
  const running = thread.jobs?.find((j) => ["pending", "running"].includes(j.status));
  const steps = thread.steps?.filter((s) => s.job_id === running?.id).slice(-2) || [];
  const decide = (approve: boolean) =>
    action.run(async (client) => {
      if (!selected) return;
      const result = await client.call<Thread | { state: Thread } | Bootstrap>(
        approve ? "approveProposal" : "rejectProposal",
        { assistantId: thread.assistant.id, id: selected.id, agreed },
      );
      setSelected(null);
      setAgreed(false);
      if ("state" in result) update(result.state);
      else if ("assistant" in result) update(result);
      else {
        updateBoot(result);
        update({
          ...thread,
          proposals: thread.proposals?.map((p) =>
            p.id === selected.id ? { ...p, status: approve ? "confirmed" : "rejected" } : p,
          ),
        });
      }
    });
  return (
    <>
      {running && (
        <div className="sm-agent-status" role="status">
          <LoaderCircle size={16} className="sm-spin" />
          <span>
            {steps.length ? tools[steps.at(-1)!.tool_name] || t`核对资料` : t`小安正在整理这次事项`}
          </span>
        </div>
      )}
      {thread.proposals?.map((p) => (
        <div className="sm-proposal" key={p.id}>
          <small>
            {p.status === "pending"
              ? t`请你核对`
              : p.status === "confirmed"
                ? t`已确认`
                : t`已取消`}
          </small>
          <strong>{p.label}</strong>
          {(p.status === "pending" ? p.summary : [])?.slice(0, 2).map((r, i) => (
            <p key={`${r.label}:${i}`}>
              {r.label}：{r.value}
            </p>
          ))}
          {p.status === "pending" && (
            <Button
              variant="text"
              size="sm"
              onClick={() => {
                setSelected(p);
                setAgreed(false);
              }}
            >
              {t`查看并确认`}
              <ChevronRight />
            </Button>
          )}
        </div>
      ))}
      {thread.jobs
        ?.filter((j) => j.kind !== "chat" && j.status === "failed")
        .slice(0, 1)
        .map((j) => (
          <div className="sm-run-error" key={j.id}>
            <p>{j.error || t`事项整理暂未完成`}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={action.pending}
              onClick={() =>
                action.run(async (c) =>
                  update(
                    await c.call("retryJob", { assistantId: thread.assistant.id, jobId: j.id }),
                  ),
                )
              }
            >{t`重试整理`}</Button>
          </div>
        ))}
      <Dialog
        open={!!selected}
        onOpenChange={(v) => {
          if (!v) setSelected(null);
        }}
      >
        <DialogContent
          className="sm-sheet"
          overlayClassName="sm-sheet-backdrop"
          showCloseButton={false}
          aria-describedby={undefined}
        >
          <div className="sm-sheet-toolbar">
            <Button
              variant="floating"
              size="icon-lg"
              aria-label={t`关闭确认`}
              onClick={() => setSelected(null)}
            >
              <X />
            </Button>
            <span className="sm-sheet-handle" />
            <span />
          </div>
          <div className="sm-sheet-scroll">
            <DialogTitle className="sm-sheet-title">{selected?.label}</DialogTitle>
            <p className="sm-muted">{t`小安已整理好建议。核对后，由你决定是否执行。`}</p>
            <dl className="sm-proposal-details">
              {selected?.summary?.map((r, i) => (
                <div key={`${r.label}:${i}`}>
                  <dt>{r.label}</dt>
                  <dd>{r.value}</dd>
                </div>
              ))}
            </dl>
            <label className="sm-consent">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              {t`我已核对以上内容、对象和授权范围，确认执行本次操作。`}
            </label>
            <div className="sm-actions">
              <Button
                disabled={!agreed || action.pending}
                onClick={() => decide(true)}
              >{t`确认执行`}</Button>
              <Button
                variant="outline"
                disabled={action.pending}
                onClick={() => decide(false)}
              >{t`取消这条建议`}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
