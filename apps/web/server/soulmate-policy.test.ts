import { APP_CONTENT_SECURITY_POLICY } from "@rakazo/contracts/content-security-policy";
import { describe, expect, it } from "vitest";
import { soulmateDocumentPolicy } from "./soulmate-policy";

describe("Soulmate CloudBase document policy", () => {
  const env = "soulmate-test-environment";
  it("keeps the original application and embedded policies unchanged", () => {
    for (const path of [
      "/",
      "/app",
      "/app/bots",
      "/soulmate-other/",
      "/computer-screen/screen.html",
    ])
      expect(soulmateDocumentPolicy(path, APP_CONTENT_SECURITY_POLICY, env)).toBe(
        APP_CONTENT_SECURITY_POLICY,
      );
    expect(soulmateDocumentPolicy("/soulmate/", null, env)).toBeNull();
    expect(soulmateDocumentPolicy("/soulmate/", APP_CONTENT_SECURITY_POLICY, undefined)).toBe(
      APP_CONTENT_SECURITY_POLICY,
    );
  });
  it("adds exact environment origins only to connect-src", () => {
    for (const path of ["/soulmate", "/soulmate/", "/soulmate/index.html"]) {
      const policy = soulmateDocumentPolicy(path, APP_CONTENT_SECURITY_POLICY, env)!;
      expect(policy).toContain(
        `connect-src 'self' https://${env}.api.tcloudbasegateway.com https://${env}.ap-shanghai.tcb-api.tencentcloudapi.com;`,
      );
      expect(policy.replace(/connect-src [^;]+/, "connect-src 'self'")).toBe(
        APP_CONTENT_SECURITY_POLICY,
      );
      expect(policy).not.toContain("unsafe-eval");
    }
  });
  it("rejects directive injection through environment settings", () => {
    expect(() =>
      soulmateDocumentPolicy("/soulmate/", APP_CONTENT_SECURITY_POLICY, "bad; default-src *"),
    ).toThrow();
    expect(() =>
      soulmateDocumentPolicy("/soulmate/", APP_CONTENT_SECURITY_POLICY, env, "bad.example/;*"),
    ).toThrow();
  });
});
