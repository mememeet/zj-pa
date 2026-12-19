import { describe, expect, it } from "vitest";
import { bindIdentityPrompts, resolveIdentityAccess } from "./identity-access";

const charter = "请先阅读并同意《知己社区公约》。";
const identity = "请先完成实名核验，再返回原操作确认。";

describe("Web 身份确认", () => {
  it("combines concurrent consent prompts and never loops on a rejected retry", async () => {
    const calls: unknown[] = [];
    const close = bindIdentityPrompts(async (prompt) => {
      calls.push(prompt.kind);
      return true;
    });
    try {
      const request = async (op: string, input?: Record<string, unknown>) => {
        calls.push([op, input]);
      };
      expect(
        await Promise.all([
          resolveIdentityAccess(charter, request),
          resolveIdentityAccess(charter, request),
        ]),
      ).toEqual([true, true]);
      expect(await resolveIdentityAccess(charter, request, true)).toBe(false);
      expect(calls).toEqual(["charter", ["acceptCharter", { version: "v2", agreed: true }]]);
    } finally {
      close();
    }
  });
  it("retains the original action on cancellation and never sends a verdict or resubmits after authorization", async () => {
    const calls: unknown[] = [];
    let consent = false;
    let authorized = false;
    const close = bindIdentityPrompts(async () => consent);
    try {
      const request = async (op: string, input?: Record<string, unknown>) => {
        calls.push([op, input]);
        if (op === "authorizeIdentityReview") authorized = true;
        return { realName: "pending", authorized, isolated: false };
      };
      await expect(resolveIdentityAccess(charter, request)).rejects.toThrow("保留输入");
      await expect(resolveIdentityAccess(identity, request)).rejects.toThrow("未提交");
      consent = true;
      await expect(resolveIdentityAccess(identity, request, true)).rejects.toThrow("待核对");
      await expect(resolveIdentityAccess(identity, request)).rejects.toThrow("待核对");
      expect(calls).toEqual([
        ["identityStatus", undefined],
        ["identityStatus", undefined],
        ["authorizeIdentityReview", { authorized: true, version: "identity-v1" }],
        ["identityStatus", undefined],
      ]);
    } finally {
      close();
    }
  });
  it("cannot promote stale, unavailable, or unrelated replies into permission", async () => {
    const close = bindIdentityPrompts(async () => true);
    try {
      await expect(
        resolveIdentityAccess(identity, async () => ({ realName: "verified" })),
      ).rejects.toThrow("再次确认");
      await expect(
        resolveIdentityAccess(identity, async () => ({ realName: "pending", authorized: false })),
      ).rejects.toThrow("暂不可用");
      expect(await resolveIdentityAccess("其他业务错误", async () => {})).toBe(false);
    } finally {
      close();
    }
  });
});
