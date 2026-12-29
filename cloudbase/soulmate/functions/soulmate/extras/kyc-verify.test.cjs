const test = require("node:test");
const assert = require("node:assert/strict");
const { mapTencentApiError } = require("./broker-credentials");
const {
  DEFAULT_EID_APP_ID,
  isValidChinaId,
  maskName,
  maskId,
  maskPhone,
  resolveKycCapabilities,
  initKycEid,
  confirmKycEid,
  submitKycVerification,
} = require("./kyc-verify");

test("isValidChinaId validates ISO 7064 Mod 11-2 checksum and birth date", () => {
  assert.equal(isValidChinaId("11010519491231002X"), true);
  assert.equal(isValidChinaId("110105194912310021"), false);
  assert.equal(isValidChinaId("11010519990230002X"), false);
  assert.equal(isValidChinaId("12345"), false);
});

test("mask helpers hide sensitive digits and names", () => {
  assert.equal(maskName("张三"), "张*");
  assert.equal(maskName("欧阳修"), "欧*修");
  assert.equal(maskId("11010519491231002X"), "1101**********002X");
  assert.equal(maskPhone("13800138000"), "138****8000");
});

test("resolveKycCapabilities defaults to eid and disables phone_3elem fallback", () => {
  const unconfigured = resolveKycCapabilities({});
  assert.equal(unconfigured.eid, false);
  assert.equal(unconfigured.phone3Elem, false);
  assert.equal(unconfigured.phone3ElemRealtime, false);
  assert.equal(unconfigured.defaultMethod, "eid");
  assert.equal(unconfigured.eidAppId, DEFAULT_EID_APP_ID);

  const configured = resolveKycCapabilities({
    TENCENT_EID_MERCHANT_ID: "mch-001",
    TENCENTCLOUD_SECRET_ID: "sid",
    TENCENTCLOUD_SECRET_KEY: "skey",
    WECHAT_APP_ID: "wx1234567890abcdef",
    WECHAT_APP_SECRET: "sec",
  });
  assert.equal(configured.eid, true);
  assert.equal(configured.phone3ElemRealtime, false);
  assert.equal(configured.wechatPhone, false);
  assert.equal(configured.defaultMethod, "eid");

  const isolated = resolveKycCapabilities({}, { isolatedSandbox: true });
  assert.equal(isolated.eid, true);
  assert.equal(isolated.defaultMethod, "eid");

  const eidDedicated = resolveKycCapabilities({
    TENCENT_EID_MERCHANT_ID: "00EI2612251037257474",
    TENCENT_EID_SECRET_ID: "eid-sid",
    TENCENT_EID_SECRET_KEY: "eid-skey",
  });
  assert.equal(eidDedicated.eid, true);
  assert.equal(eidDedicated.defaultMethod, "eid");
});

test("mapTencentApiError turns provider failures into clear user-facing Chinese messages", () => {
  assert.match(
    mapTencentApiError("AuthFailure.UnauthorizedOperation", "", "实名核验"),
    /尚未开通|权限/,
  );
  assert.match(mapTencentApiError("FailedOperation.ImageSizeTooLarge", "", "识别"), /图片过大/);
  assert.match(mapTencentApiError("TIMEOUT", "", "微信实人核身"), /响应超时/);
});

test("initKycEid and confirmKycEid complete sandbox half-screen eID flow and stay idempotent", async () => {
  const sessions = new Map();
  let recorded = null;
  const deps = {
    env: {},
    string: (v) => String(v || "").trim(),
    requireValue: (ok, msg) => {
      if (!ok) throw new Error(msg);
    },
    getVerifier: async () => ({ provider: "sandbox" }),
    call: async (op, arg) => {
      if (op === "createKycEidSession") {
        sessions.set(arg.eidToken, { ...arg, status: "pending" });
        return { id: "s1", ...arg, status: "pending" };
      }
      if (op === "resolveKycEidSession") {
        const s = sessions.get(arg.eidToken);
        if (!s) throw new Error("missing");
        return s;
      }
      if (op === "recordKycVerification") {
        recorded = arg;
        const s = sessions.get(arg.eidToken);
        if (s) s.status = arg.verdict;
        return {
          realName: "verified",
          verifiedName: arg.verifiedName,
          maskedId: arg.maskedId,
          isolated: true,
        };
      }
      if (op === "identityStatus") {
        return { realName: "verified", verifiedName: "林清", isolated: true };
      }
      throw new Error(`unexpected op ${op}`);
    },
  };

  const session = await initKycEid({ agreed: true }, deps);
  assert.equal(session.sandbox, true);
  assert.equal(session.embedded, true);
  assert.equal(session.appId, DEFAULT_EID_APP_ID);
  assert.ok(session.eidToken.startsWith("sandbox-eid-"));

  const verified = await confirmKycEid({ eidToken: session.eidToken }, deps);
  assert.equal(verified.realName, "verified");
  assert.equal(verified.verifiedName, "林清");
  assert.equal(recorded.channel, "isolated_sample");
  assert.equal(recorded.eidToken, session.eidToken);
  assert.equal(verified.capabilities.eid, true);

  // Confirming an already-verified session returns current status idempotently
  const again = await confirmKycEid({ eidToken: session.eidToken }, deps);
  assert.equal(again.realName, "verified");
});

test("initKycEid refuses gracefully when eID is not configured outside sandbox", async () => {
  await assert.rejects(
    initKycEid(
      { agreed: true },
      {
        env: {},
        string: (v) => String(v || "").trim(),
        requireValue: (ok, msg) => {
          if (!ok) throw new Error(msg);
        },
        getVerifier: async () => ({ provider: "unavailable" }),
        call: async () => ({}),
      },
    ),
    /尚未开通/,
  );
});

test("submitKycVerification hashes PII and queues manual review when provider keys are unset", async () => {
  let recorded = null;
  const res = await submitKycVerification(
    {
      name: "张三丰",
      idNumber: "11010519491231002x",
      phone: "13800138000",
      agreed: true,
    },
    {
      env: {},
      string: (v) => String(v || "").trim(),
      requireValue: (ok, msg) => {
        if (!ok) throw new Error(msg);
      },
      call: async (op, arg) => {
        recorded = { op, arg };
        return { realName: "pending", authorized: true, ...arg };
      },
    },
  );
  assert.equal(recorded.op, "recordKycVerification");
  assert.equal(recorded.arg.channel, "manual_review");
  assert.equal(recorded.arg.verdict, "pending");
  assert.equal(recorded.arg.maskedName, "张*丰");
  assert.equal(recorded.arg.maskedId, "1101**********002X");
  assert.equal(recorded.arg.maskedPhone, "138****8000");
  assert.equal(recorded.arg.identityHash.length, 64);
  assert.ok(!JSON.stringify(recorded).includes("11010519491231002X"));
  assert.equal(res.realName, "pending");
  assert.equal(res.capabilities.defaultMethod, "eid");
});
