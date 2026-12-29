import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file, globals = {}) {
  const result = await build({
    entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname],
    bundle: true,
    format: "cjs",
    write: false,
    platform: "node",
  });
  const mod = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    require: () => ({}),
    console,
    setTimeout,
    clearTimeout,
    ...globals,
  });
  return mod.exports;
}

test("miniprogram personal KYC uses eID half-screen or carrier 3-element flow without ID card photo uploads", async () => {
  const mod = await load("lib/broker-onboarding.ts");
  const {
    ONBOARDING_STEPS,
    initialBrokerForm,
    validateStepLocally,
    buildVerifyPayload,
    buildApplyBrokerPayload,
    returnFieldLabels,
  } = mod;

  assert.deepEqual([...ONBOARDING_STEPS.map((s) => s.key)], ["identity", "qualification"]);

  const form = initialBrokerForm(undefined, {
    name: "张明",
    city: "上海",
    area: "浦东",
  });
  assert.equal(form.brokerType, "individual");
  assert.equal(form.organization, "个人独立经纪人");
  assert.equal(form.name, "张明");
  assert.equal(form.serviceArea, "浦东");

  // Step 1 (eID primary): validates name and 18-digit ID (InputType=4 1:1 face verify); no ID photos or phone
  const eidErrors = validateStepLocally("identity", form, {}, { kycMethod: "eid" });
  assert.ok(eidErrors.idNumber);
  assert.equal(eidErrors.phone, undefined);
  assert.equal(eidErrors.id_card_front, undefined);
  assert.equal(eidErrors.id_card_back, undefined);

  // Step 1 (carrier 3-element fallback): validates name, 18-digit ID, 11-digit phone; no ID photos
  const idErrors = validateStepLocally("identity", form, {}, { kycMethod: "phone_3elem" });
  assert.ok(idErrors.idNumber);
  assert.ok(idErrors.phone);
  assert.equal(idErrors.id_card_front, undefined);
  assert.equal(idErrors.id_card_back, undefined);
  assert.equal(idErrors.face_snapshot, undefined);

  // Step 2 (qualification): requires city, phone, qualification cert & certNo; no agency fields
  const qualErrors = validateStepLocally("qualification", form, {});
  assert.ok(qualErrors.phone);
  assert.ok(qualErrors.certNo);
  assert.ok(qualErrors.qualification_cert);
  assert.equal(qualErrors.organization, undefined);
  assert.equal(qualErrors.licenseCreditCode, undefined);

  form.phone = "13800138000";
  form.certNo = "BJ202600888";
  form.idNumber = "11010519920818456X";
  const materials = {
    qualification_cert: {
      id: "m3",
      slot: "qualification_cert",
      file_id: "f3",
      name: "c.jpg",
      mime: "image/jpeg",
      size_bytes: 10,
    },
  };
  assert.equal(
    Object.keys(validateStepLocally("identity", form, {}, { kycMethod: "phone_3elem" })).length,
    0,
  );
  assert.equal(Object.keys(validateStepLocally("qualification", form, materials)).length, 0);

  // Reusing account KYC omits plaintext idNumber and only sends qualification_cert
  const verifyPayload = buildVerifyPayload("all", form, materials, { useAccountKyc: true });
  assert.equal(verifyPayload.brokerType, "individual");
  assert.equal(verifyPayload.useAccountKyc, true);
  assert.equal("idNumber" in verifyPayload, false);
  assert.deepEqual({ ...verifyPayload.materialIds }, { qualification_cert: "m3" });

  const applyPayload = buildApplyBrokerPayload(form, materials, { useAccountKyc: true });
  assert.equal(applyPayload.agreed, true);
  assert.equal(applyPayload.brokerType, "individual");
  assert.equal(applyPayload.useAccountKyc, true);
  assert.equal("idNumber" in applyPayload, false);
  assert.equal(applyPayload.organization, "个人独立经纪人");
  assert.deepEqual({ ...applyPayload.materialIds }, { qualification_cert: "m3" });

  assert.deepEqual(
    [...returnFieldLabels(["qualification_cert", "id_card_front"])],
    ["执业资格证", "身份证人像面"],
  );
});

test("eid-kyc launches half-screen eID mini program, falls back to full navigation, and resolves on App.onShow", async () => {
  const launched = [];
  const storage = new Map();
  let appShowCb = null;
  const wx = {
    setStorageSync: (k, v) => storage.set(k, v),
    getStorageSync: (k) => storage.get(k),
    removeStorageSync: (k) => storage.delete(k),
    onAppShow: (cb) => {
      appShowCb = cb;
    },
    openEmbeddedMiniProgram(opts) {
      launched.push({ kind: "embedded", opts });
      opts.success?.();
    },
    navigateToMiniProgram(opts) {
      launched.push({ kind: "full", opts });
      opts.success?.();
    },
  };
  const { launchEidMiniProgram, handleEidAppShow, loadPendingEidSession, EidGestureRequiredError } =
    await load("lib/eid-kyc.ts", { wx });

  // Half-screen happy path (persists pending token and resolves strictly on scene=1038)
  const pending = launchEidMiniProgram({
    eidToken: "eid-tok-123",
    appId: "wx0e2cb0b052a91c92",
    embedded: true,
    sandbox: false,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(launched.length, 1);
  assert.equal(launched[0].kind, "embedded");
  assert.equal(launched[0].opts.appId, "wx0e2cb0b052a91c92");
  assert.equal(launched[0].opts.path, "pages/huiyan/index");
  assert.equal(launched[0].opts.extraData.useHuiyan, true);
  assert.equal(launched[0].opts.extraData.huiyanToken, "eid-tok-123");
  assert.equal(loadPendingEidSession()?.eidToken, "eid-tok-123");

  // Non-1038 onShow (e.g. camera permission popup) does not immediately abort before 1038 arrives
  handleEidAppShow({ scene: 1001 });
  appShowCb?.({
    scene: 1038,
    referrerInfo: {
      appId: "wx0e2cb0b052a91c92",
      extraData: { token: "eid-tok-123", verifyDone: true },
    },
  });
  const res = await pending;
  assert.equal(res.eidToken, "eid-tok-123");
  assert.equal(res.sandbox, false);
  assert.equal(res.verifyDone, true);

  // Fallback when embedded fails with unsupported error
  wx.openEmbeddedMiniProgram = (opts) =>
    opts.fail?.({ errMsg: "openEmbeddedMiniProgram:fail unsupported" });
  const fallback = launchEidMiniProgram({
    eidToken: "eid-tok-456",
    appId: "wx0e2cb0b052a91c92",
    embedded: true,
    sandbox: false,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(launched.length, 2);
  assert.equal(launched[1].kind, "full");
  handleEidAppShow({
    scene: 1038,
    referrerInfo: {
      appId: "wx0e2cb0b052a91c92",
      extraData: { token: "eid-tok-456", verifyDone: true },
    },
  });
  const fallbackRes = await fallback;
  assert.equal(fallbackRes.eidToken, "eid-tok-456");

  // Synchronous gesture requirement surfaces EidGestureRequiredError cleanly
  wx.openEmbeddedMiniProgram = (opts) =>
    opts.fail?.({ errMsg: "openEmbeddedMiniProgram:fail can only be invoked by user TAP gesture" });
  wx.navigateToMiniProgram = (opts) =>
    opts.fail?.({ errMsg: "navigateToMiniProgram:fail can only be invoked by user TAP gesture" });
  await assert.rejects(
    launchEidMiniProgram({
      eidToken: "eid-tok-tap",
      appId: "wx0e2cb0b052a91c92",
      embedded: true,
      sandbox: false,
    }),
    (err) => err instanceof EidGestureRequiredError && err.session.eidToken === "eid-tok-tap",
  );

  // User cancel rejects cleanly without fallback
  wx.openEmbeddedMiniProgram = (opts) =>
    opts.fail?.({ errMsg: "openEmbeddedMiniProgram:fail cancel" });
  await assert.rejects(
    launchEidMiniProgram({
      eidToken: "eid-tok-789",
      appId: "wx0e2cb0b052a91c92",
      embedded: true,
      sandbox: false,
    }),
    /已取消/,
  );
  assert.equal(launched.length, 2);
});
