import { COMMUNITY_CHARTER } from "@rakazo/contracts/soulmate-client";
import { Dialog, DialogContent, DialogTitle } from "@rakazo/ui-web/components/ui/dialog";
import { useEffect, useRef, useState } from "react";
import type { IdentityPrompt } from "./identity-access";
import { bindIdentityPrompts } from "./identity-access";
import "./identity.css";

export function IdentityAccess({ home = false }: { home?: boolean }) {
  const [prompt, setPrompt] = useState<IdentityPrompt | { kind: "read" } | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  useEffect(() => {
    const unbind = bindIdentityPrompts(
      (next) =>
        new Promise<boolean>((resolve) => {
          if (resolver.current) {
            resolve(false);
            return;
          }
          resolver.current = resolve;
          setPrompt(next);
        }),
    );
    return () => {
      unbind();
      resolver.current?.(false);
      resolver.current = null;
    };
  }, []);
  const finish = (accepted: boolean) => {
    resolver.current?.(accepted);
    resolver.current = null;
    setPrompt(null);
  };
  const status = prompt?.kind === "review" ? prompt.status : null;
  const pending = status?.realName === "pending" && status.authorized;
  const charter = COMMUNITY_CHARTER;
  const rules = (
    <ol className="id-rules">
      {charter.rules.map((rule) => (
        <li key={rule.index}>
          <strong>{rule.title}</strong>
          <p>{rule.detail}</p>
        </li>
      ))}
    </ol>
  );
  return (
    <>
      {home && (
        <button type="button" className="id-home-link" onClick={() => setPrompt({ kind: "read" })}>
          社区公约
        </button>
      )}
      <Dialog
        open={!!prompt}
        onOpenChange={(open) => {
          if (!open) finish(false);
        }}
      >
        <DialogContent
          className="id-popup"
          overlayClassName="id-mask"
          showCloseButton={false}
          aria-describedby={undefined}
        >
          <DialogTitle className="id-title">
            {status ? (pending ? "实名待核对" : "实名核验") : charter.title}
          </DialogTitle>
          <div className="id-copy">
            {status ? (
              <>
                {status.isolated && <p className="id-note">隔离联调仅使用样例回执。</p>}
                {pending ? (
                  <p>
                    已收到本次授权，正在等待有效核验回执和人工复核。核验完成后，请返回原操作确认。
                  </p>
                ) : (
                  <>
                    {status.realName !== "unverified" && (
                      <p>
                        {
                          {
                            failed: "上次核验未通过。",
                            expired: "上次核验已过期。",
                            revoked: "上次核验已撤销。",
                            pending: "这次申请还需要本人授权。",
                            verified: "",
                          }[status.realName]
                        }
                      </p>
                    )}
                    <p>
                      本次操作需要实名。授权后，审核人员可在 24
                      小时内核对本人账号与实名回执是否一致。请勿在聊天中发送证件。
                    </p>
                  </>
                )}
                {!status.isolated && (
                  <p className="id-note">正式核验通道暂不可用，申请将保留待核对。</p>
                )}
                <p>原内容已保留，核验通过后仍需你确认提交。</p>
              </>
            ) : prompt?.kind === "read" ? (
              rules
            ) : (
              <>
                <p>{charter.shortText}</p>
                <details>
                  <summary>查看完整公约</summary>
                  {rules}
                </details>
              </>
            )}
          </div>
          <div className="id-actions">
            {pending || prompt?.kind === "read" ? (
              <button type="button" className="id-primary" onClick={() => finish(false)}>
                返回
              </button>
            ) : (
              <>
                <button type="button" onClick={() => finish(false)}>
                  暂时返回
                </button>
                <button type="button" className="id-primary" onClick={() => finish(true)}>
                  {status ? "授权本次核验" : "我已阅读并同意"}
                </button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
