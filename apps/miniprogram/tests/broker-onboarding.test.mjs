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

test("miniprogram broker onboarding enforces mandatory qualification cert for both agency and individual roles", async () => {
  const mod = await load("lib/broker-onboarding.ts");
  const {
    initialBrokerForm,
    validateStepLocally,
    buildVerifyPayload,
    buildApplyBrokerPayload,
    returnFieldLabels,
  } = mod;

  const agencyForm = initialBrokerForm(undefined, {
    name: "张明",
    city: "上海",
    area: "浦东",
    organization: "上海安居房地产经纪有限公司",
  });
  assert.equal(agencyForm.brokerType, "agency");
  assert.equal(agencyForm.name, "张明");
  assert.equal(agencyForm.serviceArea, "浦东");

  // Step 1 requires phone
  assert.ok(validateStepLocally("role", agencyForm, {}).phone);
  agencyForm.phone = "13800138000";
  assert.equal(Object.keys(validateStepLocally("role", agencyForm, {})).length, 0);

  // Step 2 requires valid 18-digit ID format and front/back images
  const idErrors = validateStepLocally("identity", agencyForm, {});
  assert.ok(idErrors.idNumber);
  assert.ok(idErrors.id_card_front);
  assert.ok(idErrors.id_card_back);

  // Step 3: agency requires qualification cert + business license + credit code + employment proof
  const agencyQualErrors = validateStepLocally("qualification", agencyForm, {});
  assert.ok(agencyQualErrors.certNo);
  assert.ok(agencyQualErrors.qualification_cert);
  assert.ok(agencyQualErrors.licenseCreditCode);
  assert.ok(agencyQualErrors.business_license);
  assert.ok(agencyQualErrors.employment_proof);

  // Switch to individual role: qualification cert stays mandatory, agency fields are not required
  const indivForm = { ...agencyForm, brokerType: "individual" };
  const indivQualErrors = validateStepLocally("qualification", indivForm, {});
  assert.ok(indivQualErrors.certNo);
  assert.ok(indivQualErrors.qualification_cert);
  assert.equal(indivQualErrors.licenseCreditCode, undefined);
  assert.equal(indivQualErrors.business_license, undefined);
  assert.equal(indivQualErrors.employment_proof, undefined);

  indivForm.certNo = "BJ202600888";
  indivForm.idNumber = "11010519920818456X";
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
  assert.equal(Object.keys(validateStepLocally("qualification", indivForm, materials)).length, 0);

  const verifyPayload = buildVerifyPayload("all", indivForm, materials);
  assert.equal(verifyPayload.brokerType, "individual");
  assert.equal(verifyPayload.licenseCreditCode, "");
  assert.deepEqual(
    { ...verifyPayload.materialIds },
    {
      id_card_front: "m1",
      id_card_back: "m2",
      qualification_cert: "m3",
    },
  );

  const applyPayload = buildApplyBrokerPayload(indivForm, materials);
  assert.equal(applyPayload.agreed, true);
  assert.equal(applyPayload.organization, "个人独立经纪人");

  assert.deepEqual(
    [...returnFieldLabels(["qualification_cert", "business_license"])],
    ["行业资格证", "机构营业执照"],
  );
});
