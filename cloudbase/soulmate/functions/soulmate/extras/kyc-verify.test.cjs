const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isValidChinaId,
  maskName,
  maskId,
  maskPhone,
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

test("submitKycVerification hashes PII and queues manual review when provider keys are unset", async () => {
  const prevId = process.env.TENCENTCLOUD_SECRET_ID;
  const prevKey = process.env.TENCENTCLOUD_SECRET_KEY;
  delete process.env.TENCENTCLOUD_SECRET_ID;
  delete process.env.TENCENTCLOUD_SECRET_KEY;
  let recorded = null;
  try {
    const res = await submitKycVerification(
      {
        name: "张三丰",
        idNumber: "11010519491231002x",
        phone: "13800138000",
        agreed: true,
      },
      {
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
  } finally {
    if (prevId !== undefined) process.env.TENCENTCLOUD_SECRET_ID = prevId;
    if (prevKey !== undefined) process.env.TENCENTCLOUD_SECRET_KEY = prevKey;
  }
});
