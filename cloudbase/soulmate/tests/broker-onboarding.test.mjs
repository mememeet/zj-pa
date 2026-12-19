import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");
const {
  validateChineseIdCard,
  validateCreditCode,
  createBrokerVerifier,
  maskIdCard,
} = require("../functions/soulmate/broker-verification.js");

function makeChineseId(prefix17) {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const chars = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(prefix17[i]) * weights[i];
  return prefix17 + chars[sum % 11];
}

function makeCreditCode(prefix17) {
  const chars = "0123456789ABCDEFGHJKLMNPQRTUWXY";
  const weights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += chars.indexOf(prefix17[i]) * weights[i];
  return prefix17 + chars[(31 - (sum % 31)) % 31];
}

const VALID_ID_1 = makeChineseId("31010419900512123");
const VALID_ID_2 = makeChineseId("11010519920818456");
const UNDERAGE_ID = makeChineseId("31010420150512123");
const VALID_USCC = makeCreditCode("91310000MA1FL1234");

async function uploadKyc(
  db,
  service,
  owner,
  slot,
  name = `${slot}.jpg`,
  mime = "image/jpeg",
  size = 1024,
) {
  const intent = await service.dispatch(owner, {
    op: "brokerMaterialIntent",
    input: { slot, name, mime, size },
  });
  const slash = intent.cloud_path.indexOf("/");
  const bucket = intent.cloud_path.slice(0, slash);
  const path = intent.cloud_path.slice(slash + 1);
  await db.query(
    "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES($1,$2,$3,$4)",
    [bucket, path, owner, JSON.stringify({ size, mimetype: mime })],
  );
  return service.dispatch(owner, {
    op: "brokerMaterialCommit",
    input: { id: intent.id, fileId: intent.cloud_path },
  });
}

test("Chinese ID card and USCC validators enforce real GB checksums and pluggable verification rules", async () => {
  assert.equal(validateChineseIdCard(VALID_ID_1).valid, true);
  assert.equal(validateChineseIdCard(`${VALID_ID_1.slice(0, 17)}0`).valid, false);
  assert.equal(validateChineseIdCard(UNDERAGE_ID).valid, false);
  assert.equal(maskIdCard(VALID_ID_1), `3101**********${VALID_ID_1.slice(-4)}`);

  assert.equal(validateCreditCode(VALID_USCC).valid, true);
  assert.equal(validateCreditCode(`${VALID_USCC.slice(0, 17)}0`).valid, false);

  const unavailable = createBrokerVerifier({ env: {} });
  assert.equal(unavailable.provider, "unavailable");
  await assert.rejects(unavailable.verifyAll({}), /暂不可用/);
  const verifier = createBrokerVerifier({ env: { BROKER_VERIFY_PROVIDER: "sandbox" } });
  assert.equal(verifier.provider, "sandbox");

  const mismatch = await verifier.verifyAll({
    brokerType: "agency",
    name: "张明",
    idNumber: VALID_ID_1,
    certType: "national_broker",
    certNo: "202631010001",
    organization: "上海安居房地产经纪有限公司",
    licenseCreditCode: VALID_USCC,
    materials: {
      id_card_front: { file_id: "b/front.jpg", name: "front.jpg" },
      id_card_back: { file_id: "b/back.jpg", name: "back.jpg" },
      face_snapshot: { file_id: "b/face.jpg", name: "face.jpg" },
      qualification_cert: { file_id: "b/cert.jpg", name: "cert_MISMATCH.jpg" },
      business_license: { file_id: "b/lic.jpg", name: "license_SCOPE_INVALID.jpg" },
      employment_proof: { file_id: "b/emp.jpg", name: "emp.jpg" },
    },
  });
  assert.equal(mismatch.overall_status, "failed");
  assert.equal(mismatch.risk_level, "high");
  assert.ok(mismatch.blockers.some((b) => b.includes("姓名不一致")));
  assert.ok(mismatch.blockers.some((b) => b.includes("经营范围")));

  // Missing OCR fields and inconsistent codes cannot be replaced by user input.
  const incomplete = createBrokerVerifier({
    env: {},
    adapter: {
      name: "offline-test",
      ocrQualification: async () => ({ ok: true, holderName: "", certNo: "" }),
      ocrAndCheckAgency: async ({ companyName }) => ({
        ok: true,
        companyName,
        creditCode: "different",
        businessScopeMatched: true,
      }),
    },
  });
  const unreadable = await incomplete.verifyQualification({
    certType: "national_broker",
    name: "示例",
    certNo: "TEST1234",
    materials: { qualification_cert: { file_id: "test-cert" } },
  });
  assert.equal(unreadable.status, "failed");
  assert.equal(unreadable.name_matched, false);
  const conflict = await incomplete.verifyAgency({
    brokerType: "agency",
    organization: "示例机构",
    licenseCreditCode: VALID_USCC,
    materials: {
      business_license: { file_id: "test" },
      employment_proof: { file_id: "test-authorization" },
    },
  });
  assert.equal(conflict.status, "failed");
  assert.ok(conflict.blockers.some((reason) => reason.includes("代码与填写内容不一致")));

  // Pluggable custom adapter overrides configured adapters.
  const custom = createBrokerVerifier({
    adapter: {
      name: "custom-adapter",
      ocrIdCard: async () => ({
        ok: true,
        name: "林清",
        idNumber: VALID_ID_2,
        validUntil: "长期",
        warnings: [],
      }),
      verifyFaceAndIdentity: async () => ({ ok: true, livenessScore: 99, faceMatchScore: 98 }),
      ocrQualification: async () => ({
        ok: true,
        certType: "national_associate",
        certNo: "BJ20269999",
        holderName: "林清",
        validUntil: "长期",
      }),
      ocrAndCheckAgency: async () => ({
        ok: true,
        companyName: "",
        creditCode: "",
        enterpriseStatus: "",
        businessScopeMatched: true,
      }),
    },
  });
  const okIndividual = await custom.verifyAll({
    brokerType: "individual",
    name: "林清",
    idNumber: VALID_ID_2,
    certType: "national_associate",
    certNo: "BJ20269999",
    materials: {
      id_card_front: { file_id: "b/front.jpg", name: "front.jpg" },
      id_card_back: { file_id: "b/back.jpg", name: "back.jpg" },
      face_snapshot: { file_id: "b/face.jpg", name: "face.jpg" },
      qualification_cert: { file_id: "b/cert.jpg", name: "cert.jpg" },
    },
  });
  assert.equal(okIndividual.provider, "custom-adapter");
  assert.equal(okIndividual.overall_status, "passed");
  assert.equal(okIndividual.qualification.authority_status, "manual_required");
  assert.equal(okIndividual.agency.status, "skipped");
  assert.equal(okIndividual.blockers.length, 0);
});

test("full agency & individual onboarding, duplicate ID guard, and production vs isolated ops review", async () => {
  const { db, rpc } = await database();
  try {
    const key = randomBytes(32).toString("base64");
    // This adapter exists only in the offline database test. Production no longer
    // silently receives positive sandbox responses when no provider is configured.
    const brokerVerifier = createBrokerVerifier({
      adapter: {
        name: "offline-test",
        ocrIdCard: async ({ claimedName, claimedIdNumber }) => ({
          ok: true,
          name: claimedName,
          idNumber: claimedIdNumber,
          validUntil: "长期",
        }),
        verifyFaceAndIdentity: async () => ({ ok: true, faceMatchScore: 96 }),
        ocrQualification: async ({ certNo, holderName }) => ({
          ok: true,
          certNo,
          holderName,
          validUntil: "长期",
        }),
        ocrAndCheckAgency: async ({ companyName, creditCode }) => ({
          ok: true,
          companyName,
          creditCode,
          businessScopeMatched: true,
        }),
      },
    });
    const service = createService({ rpc, box: secretBox(key), idHashSecret: key, brokerVerifier });

    // Create production users: agency broker, individual broker, duplicate-ID attacker, production operator
    const agencyBot = (await rpc("prod-agency", "createAssistant", { role: "broker" })).assistant
      .id;
    const indivBot = (await rpc("prod-indiv", "createAssistant", { role: "broker" })).assistant.id;
    const dupBot = (await rpc("prod-dup", "createAssistant", { role: "broker" })).assistant.id;
    await rpc("prod-ops", "bootstrap");
    await db.query(
      "INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal('prod-ops'))",
    );

    // Non-operator cannot access opsHome
    await assert.rejects(service.dispatch("prod-agency", { op: "opsHome" }), /仅运营人员/);
    const opsBoot = await service.dispatch("prod-ops", { op: "bootstrap" });
    assert.deepEqual(opsBoot.ops, { allowed: true, mode: "production" });

    // 1. Agency broker uploads KYC materials (isolated from chat assets)
    const front = await uploadKyc(db, service, "prod-agency", "id_card_front");
    const back = await uploadKyc(db, service, "prod-agency", "id_card_back");
    const face = await uploadKyc(db, service, "prod-agency", "face_snapshot");
    const cert = await uploadKyc(db, service, "prod-agency", "qualification_cert");
    const license = await uploadKyc(db, service, "prod-agency", "business_license");
    const employment = await uploadKyc(db, service, "prod-agency", "employment_proof");
    const filing = await uploadKyc(db, service, "prod-agency", "agency_filing");

    const agencyStateBefore = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.equal(agencyStateBefore.assets.length, 0, "KYC files must never enter chat assets");

    // Foreground real-time step verification
    const idStep = await service.dispatch("prod-agency", {
      op: "brokerVerifyStep",
      input: {
        step: "identity",
        name: "张明",
        idNumber: VALID_ID_1,
        materialIds: {
          id_card_front: front.id,
          id_card_back: back.id,
          face_snapshot: face.id,
        },
      },
    });
    assert.equal(idStep.passed, true);
    assert.equal(idStep.identity.status, "passed");

    // Submit agency broker application
    const agencyPayload = {
      brokerType: "agency",
      name: "张明",
      phone: "13800138000",
      city: "上海",
      serviceArea: "浦东新区 · 世纪公园",
      yearsExperience: 6,
      idNumber: VALID_ID_1,
      idCardValidUntil: "2020.05.01-2030.05.01",
      certType: "national_broker",
      certNo: "202631010888",
      certValidUntil: "2029-12-31",
      organization: "上海安居房地产经纪有限公司",
      storeName: "世纪公园一店",
      licenseCreditCode: VALID_USCC,
      filingNo: "沪房经备2026-0018",
      materialIds: {
        id_card_front: front.id,
        id_card_back: back.id,
        face_snapshot: face.id,
        qualification_cert: cert.id,
        business_license: license.id,
        employment_proof: employment.id,
        agency_filing: filing.id,
      },
      agreed: true,
    };
    const originalRequest = randomUUID();
    const submitted = await service.dispatch("prod-agency", {
      requestId: originalRequest,
      op: "business",
      input: {
        assistantId: agencyBot,
        channel: "business",
        action: "applyBroker",
        input: agencyPayload,
        label: "提交房产中介经纪人入驻资料",
      },
    });
    assert.equal(submitted.state.business.broker.status, "pending");
    assert.equal(submitted.state.business.broker.broker_type, "agency");
    assert.equal(submitted.state.business.broker.id_card_masked, maskIdCard(VALID_ID_1));
    assert.equal("id_card_encrypted" in submitted.state.business.broker, false);
    assert.equal("id_card_hash" in submitted.state.business.broker, false);

    // Duplicate ID card on another account must be rejected
    const dupFront = await uploadKyc(db, service, "prod-dup", "id_card_front");
    const dupBack = await uploadKyc(db, service, "prod-dup", "id_card_back");
    const dupCert = await uploadKyc(db, service, "prod-dup", "qualification_cert");
    await assert.rejects(
      service.dispatch("prod-dup", {
        op: "business",
        input: {
          assistantId: dupBot,
          channel: "business",
          action: "applyBroker",
          input: {
            brokerType: "individual",
            name: "张明",
            phone: "13900139000",
            city: "上海",
            idNumber: VALID_ID_1,
            certType: "national_associate",
            certNo: "202631019999",
            materialIds: {
              id_card_front: dupFront.id,
              id_card_back: dupBack.id,
              qualification_cert: dupCert.id,
            },
            agreed: true,
          },
          label: "重复身份证测试",
        },
      }),
      /已绑定其他经纪人账号/,
    );

    // 2. Individual broker onboarding (qualification cert mandatory, no agency license needed)
    const iFront = await uploadKyc(db, service, "prod-indiv", "id_card_front");
    const iBack = await uploadKyc(db, service, "prod-indiv", "id_card_back");
    const iCert = await uploadKyc(db, service, "prod-indiv", "qualification_cert");
    const indivSubmitted = await service.dispatch("prod-indiv", {
      op: "business",
      input: {
        assistantId: indivBot,
        channel: "business",
        action: "applyBroker",
        input: {
          brokerType: "individual",
          name: "林清",
          phone: "13700137000",
          city: "北京",
          serviceArea: "朝阳区",
          idNumber: VALID_ID_2,
          certType: "local_card",
          certNo: "BJ202606688",
          certQrUrl: "https://www.breaa.cn/verify/BJ202606688",
          materialIds: {
            id_card_front: iFront.id,
            id_card_back: iBack.id,
            qualification_cert: iCert.id,
          },
          agreed: true,
        },
        label: "提交个人经纪人入驻资料",
      },
    });
    assert.equal(indivSubmitted.state.business.broker.broker_type, "individual");
    assert.equal(indivSubmitted.state.business.broker.verification.agency.status, "skipped");

    // 3. Production operator reviews queue, filters, inspects detail & signed material
    const opsHome = await service.dispatch("prod-ops", {
      op: "opsHome",
      input: { status: "pending" },
    });
    assert.equal(opsHome.mode, "production");
    assert.equal(opsHome.stats.pending, 2);
    assert.equal(opsHome.brokers.length, 2);

    const onlyIndiv = await service.dispatch("prod-ops", {
      op: "opsHome",
      input: { brokerType: "individual", query: "林清" },
    });
    assert.equal(onlyIndiv.brokers.length, 1);
    assert.equal(onlyIndiv.brokers[0].name, "林清");

    const agencyId = opsHome.brokers.find((b) => b.name === "张明").account_id;
    const detail = await service.dispatch("prod-ops", {
      op: "opsBrokerDetail",
      input: { id: agencyId },
    });
    assert.equal(detail.broker.cert_no, "202631010888");
    assert.equal(detail.history.length, 1);
    assert.equal("id_card_encrypted" in detail.broker, false);

    const matRef = await service.dispatch("prod-ops", {
      op: "opsBrokerMaterial",
      input: { id: agencyId, slot: "qualification_cert" },
    });
    assert.equal(matRef.bucket, "soulmate-web-assets");
    assert.ok(matRef.path.includes("/broker-kyc/"));

    // Production ops cannot run isolated testReceipt
    await assert.rejects(
      service.dispatch("prod-ops", {
        op: "opsOperation",
        input: {
          action: "testReceipt",
          input: { case: agencyId, revision: 1, data: {} },
        },
      }),
      /正式运营后台仅开放/,
    );

    // Return agency broker with specific returnFields -> broker resubmits -> ops approves -> suspends -> restores
    await service.dispatch("prod-ops", {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: {
          id: agencyId,
          decision: "returned",
          reason: "请补充清晰的资格证原件",
          returnFields: ["qualification_cert", "employment_proof"],
        },
      },
    });
    const returnedState = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.equal(returnedState.business.broker.status, "returned");
    assert.deepEqual(returnedState.business.broker.return_fields, [
      "qualification_cert",
      "employment_proof",
    ]);
    assert.ok(
      returnedState.messages.some(
        (m) =>
          m.kind === "assistant" &&
          m.body.includes("【待补正】") &&
          m.body.includes("行业资格证") &&
          m.body.includes("机构接单授权书"),
      ),
      "Broker should receive return notification message in chat",
    );

    // Broker resubmits
    await service.dispatch("prod-agency", {
      op: "business",
      input: {
        assistantId: agencyBot,
        channel: "business",
        action: "applyBroker",
        input: agencyPayload,
        label: "补正并重新提交",
      },
    });
    const detail2 = await service.dispatch("prod-ops", {
      op: "opsBrokerDetail",
      input: { id: agencyId },
    });
    assert.equal(detail2.broker.submission_count, 2);
    assert.equal(detail2.history.length, 2);
    assert.equal(detail2.events.length, 1);

    // Approve -> broker receives notification and can access board
    await service.dispatch("prod-ops", {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: { id: agencyId, decision: "approved", reason: "官方平台核验一致" },
      },
    });
    const approvedState = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.ok(
      approvedState.messages.some(
        (m) =>
          m.kind === "assistant" &&
          m.body.includes("【审核通过】") &&
          m.body.includes("官方平台核验一致"),
      ),
      "Broker should receive approval notification message in chat",
    );
    const boardOk = await service.dispatch("prod-agency", {
      op: "businessRead",
      input: { assistantId: agencyBot, channel: "business", action: "board", input: {} },
    });
    assert.ok(Array.isArray(boardOk.result));

    // Suspend -> broker receives suspension notice and loses board access
    await service.dispatch("prod-ops", {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: { id: agencyId, decision: "suspended", reason: "收到合规核查通知，暂挂资格" },
      },
    });
    const suspendedState = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.ok(
      suspendedState.messages.some(
        (m) => m.kind === "assistant" && m.body.includes("【资格已暂停】"),
      ),
    );
    await assert.rejects(
      service.dispatch("prod-agency", {
        op: "businessRead",
        input: { assistantId: agencyBot, channel: "business", action: "board", input: {} },
      }),
      /审核通过后/,
    );

    // Restore -> broker receives restoration notice and regains board access
    await service.dispatch("prod-ops", {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: { id: agencyId, decision: "restored", reason: "复核无异常，恢复执业" },
      },
    });
    const restoredState = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.ok(
      restoredState.messages.some(
        (m) => m.kind === "assistant" && m.body.includes("【资格已恢复】"),
      ),
    );
    const boardRestored = await service.dispatch("prod-agency", {
      op: "businessRead",
      input: { assistantId: agencyBot, channel: "business", action: "board", input: {} },
    });
    assert.ok(Array.isArray(boardRestored.result));

    // Changing city reopens review and disables the original service immediately.
    const move = await service.dispatch("prod-agency", {
      op: "business",
      input: {
        assistantId: agencyBot,
        channel: "business",
        action: "applyBroker",
        input: { ...agencyPayload, city: "南京市" },
        label: "变更服务城市",
      },
    });
    assert.equal(move.state.business.broker.city, "南京");
    assert.equal(move.state.business.broker.status, "pending");
    await assert.rejects(
      service.dispatch("prod-agency", {
        op: "businessRead",
        input: { assistantId: agencyBot, channel: "business", action: "board", input: {} },
      }),
      /审核通过后/,
    );
    await service.dispatch("prod-ops", {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: { id: agencyId, decision: "approved", reason: "已复核新城市服务资格" },
      },
    });
    await service.dispatch("prod-agency", {
      op: "business",
      requestId: originalRequest,
      input: {
        assistantId: agencyBot,
        channel: "business",
        action: "applyBroker",
        input: agencyPayload,
        label: "提交房产中介经纪人入驻资料",
      },
    });
    const afterReplay = await rpc("prod-agency", "state", { assistantId: agencyBot });
    assert.equal(afterReplay.business.broker.status, "approved");
    assert.equal(afterReplay.business.broker.city, "南京");

    // 4. Isolated review ops stays strictly isolated from production data
    await rpc("iso-ops", "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES('iso-ops','ops','iso-group')",
    );
    const isoBoot = await service.dispatch("iso-ops", { op: "bootstrap" });
    assert.deepEqual(isoBoot.ops, { allowed: true, mode: "isolated" });
    const isoHome = await service.dispatch("iso-ops", { op: "opsHome" });
    assert.equal(isoHome.mode, "isolated");
    assert.equal(isoHome.brokers.length, 0, "Isolated ops must never see production brokers");
  } finally {
    await db.close();
  }
});
