import { COMMUNITY_CHARTER } from "./credit";

type Identity = {
  authorized?: boolean;
  isolated?: boolean;
  realName: "unverified" | "pending" | "verified" | "expired" | "failed" | "revoked";
};
type Request = (operation: string, input?: Record<string, unknown>) => Promise<unknown>;

const charterRequired = "请先阅读并同意《知己社区公约》。";
const identityRequired = "请先完成实名核验，再返回原操作确认。";

export function isAccessDenied(error: unknown) {
  return error instanceof Error && [charterRequired, identityRequired].includes(error.message);
}

async function confirmCharter() {
  const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
  const page = pages[pages.length - 1] as { confirmCharter?: () => Promise<boolean> } | undefined;
  if (page?.confirmCharter) return page.confirmCharter();

  // Keep the active form mounted, including on old and shared conversation routes.
  const charter = COMMUNITY_CHARTER;
  for (;;) {
    const choice = await wx
      .showActionSheet({
        alertText: charter.shortText,
        itemList: ["查看完整公约", "我已阅读并同意", "暂时返回"],
      })
      .catch(() => null);
    if (choice?.tapIndex !== 0) return choice?.tapIndex === 1;
    const viewed = await wx
      .showModal({
        title: charter.title,
        content: charter.rules
          .map((item) => `${item.index}. ${item.title}\n${item.detail}`)
          .join("\n\n"),
        showCancel: false,
        confirmText: "返回",
      })
      .catch(() => null);
    if (!viewed?.confirm) return false;
  }
}

let consent: Promise<void> | undefined;
export function clearConsent() {
  consent = undefined;
}

async function agree(call: Request) {
  if (!(await confirmCharter())) throw Error("已保留输入，可稍后继续。");
  await call("acceptCharter", { version: COMMUNITY_CHARTER.version, agreed: true });
}

// Only a rejected precondition may resume. Verification never submits the
// blocked action, and the client never sends an identity verdict.
export async function handleAccessError(message: string, call: Request, resumed: boolean) {
  if (message === charterRequired) {
    if (resumed) return false;
    if (!consent) {
      const pending = agree(call).finally(() => {
        if (consent === pending) clearConsent();
      });
      consent = pending;
    }
    await consent;
    return true;
  }
  if (message !== identityRequired) return false;
  const { realName, authorized, isolated } = (await call("identityStatus")) as Identity;
  if (realName === "verified") throw Error("实名核验已完成，请核对原内容后再次确认。");
  if (realName === "pending" && authorized) throw Error("实名待核对，原内容未提交。");
  const answer = await wx.showModal({
    title: realName === "unverified" ? "需要实名核验" : "请重新核验身份",
    content:
      (isolated
        ? "隔离联调仅使用样例回执。"
        : "请前往「我的 → 实名核验状态」提交实名信息，或先授权进入实名复核队列。") +
      "请勿在聊天中发送证件照片或号码。",
    confirmText: "授权核验",
    cancelText: "暂时返回",
  });
  if (!answer.confirm) throw Error("已保留输入，原内容未提交。");
  const review = (await call("authorizeIdentityReview", {
    authorized: true,
    version: "identity-v1",
  })) as Identity;
  if (review.realName === "verified") throw Error("实名核验已完成，请核对原内容后再次确认。");
  if (review.realName !== "pending" || !review.authorized)
    throw Error("核验暂不可用，请稍后重试。");
  throw Error("已授权，实名待核对，原内容未提交。");
}
