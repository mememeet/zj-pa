import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file) {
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
  });
  return mod.exports;
}

test("miniprogram simplified personal broker onboarding uses 2-step KYC + qualification flow without selfie or agency fields", async () => {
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

  // Step 1 (identity): requires front/back ID photos, name, valid 18-digit ID (no selfie)
  const idErrors = validateStepLocally("identity", form, {});
  assert.ok(idErrors.idNumber);
  assert.ok(idErrors.id_card_front);
  assert.ok(idErrors.id_card_back);
  assert.equal(idErrors.face_snapshot, undefined);

  // Step 2 (qualification): requires city, phone, qualification cert & certNo; no agency fields
  const qualErrors = validateStepLocally("qualification", form, {});
  assert.ok(qualErrors.phone);
  assert.ok(qualErrors.certNo);
  assert.ok(qualErrors.qualification_cert);
  assert.equal(qualErrors.organization, undefined);
  assert.equal(qualErrors.licenseCreditCode, undefined);
  assert.equal(qualErrors.business_license, undefined);
  assert.equal(qualErrors.employment_proof, undefined);

  form.phone = "13800138000";
  form.certNo = "BJ202600888";
  form.idNumber = "11010519920818456X";
  const materials = {
    id_card_front: {
      id: "m1",
      slot: "id_card_front",
      file_id: "f1",
      name: "a.jpg",
      mime: "image/jpeg",
      size_bytes: 10,
    },
    id_card_back: {
      id: "m2",
      slot: "id_card_back",
      file_id: "f2",
      name: "b.jpg",
      mime: "image/jpeg",
      size_bytes: 10,
    },
    qualification_cert: {
      id: "m3",
      slot: "qualification_cert",
      file_id: "f3",
      name: "c.jpg",
      mime: "image/jpeg",
      size_bytes: 10,
    },
  };
  assert.equal(Object.keys(validateStepLocally("identity", form, materials)).length, 0);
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
