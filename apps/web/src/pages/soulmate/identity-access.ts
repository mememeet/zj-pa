import { COMMUNITY_CHARTER } from "@rakazo/contracts/soulmate-client";

type Status = {
  realName: "unverified" | "pending" | "verified" | "failed" | "revoked" | "expired";
  isolated: boolean;
  authorized: boolean;
};
export type IdentityPrompt = { kind: "charter" } | { kind: "review"; status: Status };
type Ask = (prompt: IdentityPrompt) => Promise<boolean>;
type Request = (op: string, input?: Record<string, unknown>) => Promise<unknown>;
let ask: Ask | undefined;
let signing: Promise<void> | undefined;
export function bindIdentityPrompts(show: Ask) {
  ask = show;
  return () => {
    if (ask === show) {
      ask = undefined;
      signing = undefined;
    }
  };
}

export async function resolveIdentityAccess(message: string, request: Request, resumed = false) {
  const show = ask;
  if (!show) return false;
  if (message === "请先阅读并同意《知己社区公约》。" && !resumed) {
    if (!signing) {
      const attempt = show({ kind: "charter" })
        .then(async (agreed) => {
          if (!agreed) throw Error("已保留输入，可稍后继续。");
          await request("acceptCharter", { version: COMMUNITY_CHARTER.version, agreed: true });
        })
        .finally(() => {
          if (signing === attempt) signing = undefined;
        });
      signing = attempt;
    }
    await signing;
    return true;
  }
  if (message !== "请先完成实名核验，再返回原操作确认。") return false;
  const status = (await request("identityStatus")) as Status;
  if (status.realName === "verified") throw Error("实名核验已完成，请核对原内容后再次确认。");
  const agreed = await show({ kind: "review", status });
  if (status.realName === "pending" && status.authorized) throw Error("实名待核对，原内容未提交。");
  if (!agreed) throw Error("已保留输入，原内容未提交。");
  const result = (await request("authorizeIdentityReview", {
    version: "identity-v1",
    authorized: true,
  })) as Status;
  if (result.realName === "verified") throw Error("实名核验已完成，请核对原内容后再次确认。");
  if (result.realName !== "pending" || !result.authorized)
    throw Error("核验暂不可用，原内容未提交。");
  throw Error("已授权，实名待核对。核验通过后请返回原操作确认。");
}
