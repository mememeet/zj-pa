import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

const future = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const agency = "示例接待机构";
async function setup(t) {
  const { rpc, db } = await database();
  t.after(() => db.close());
  const service = createService({ rpc });
  const person = async (owner, role, room = "sample", organization = agency) => {
    await rpc(owner, "bootstrap");
    if (room)
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
        [owner, role, room],
      );
    const bot =
      role === "ops" ? null : (await rpc(owner, "createAssistant", { role })).assistant.id;
    const actor = (await db.query("SELECT soulmate_web.credit_actor($1)->>'actor' AS id", [owner]))
      .rows[0].id;
    if (role === "broker") {
      await db.query(
        `INSERT INTO anjia_workbench.broker(account_id,name,city,status,verification_ref,organization,
        cert_valid_until,id_card_valid_until) VALUES($1,'示例接待','示例','approved','test',$2,'2099-01-01','2099-01-01')`,
        [actor, organization],
      );
    }
    if (
      bot &&
      room &&
      (
        await db.query(
          "SELECT to_regprocedure('soulmate_web.required_charter()') IS NOT NULL AS ok",
        )
      ).rows[0].ok
    ) {
      await rpc(owner, "acceptCharter", { version: "v3", agreed: true });
      await db.query(
        `INSERT INTO soulmate_web.identity_review(namespace,actor,capability,status,decided_at,valid_until,evidence_ref)
        VALUES('anjia_workbench',$1,'real_name','verified',now(),now()+interval '1 day',gen_random_uuid())`,
        [actor],
      );
    }
    function call(action, args = {}, requestId = randomUUID()) {
      const input = {
        action,
        ...(bot ? { assistantId: bot } : {}),
        ...(!["ops", "list"].includes(action) ? { agreed: true } : {}),
        ...args,
      };
      return service.dispatch(owner, { op: "newHome", input, requestId });
    }
    const panel = (itemKey) => call(bot ? "list" : "ops", itemKey ? { itemKey } : {});
    const read = async (id) => (await panel()).cases.find((c) => c.id === id);
    const change = async (id, action, args) =>
      call(action, { id, revision: (await read(id)).revision, ...args });
    return { bot, actor, owner, call, panel, read, change };
  };
  const ops = await person("test-ops", "ops");
  const buyer = await person("test-buyer", "buyer");
  const receiver = await person("test-receiver", "broker");
  await db.exec(`
    INSERT INTO anjia_catalog.batch(key,active) VALUES('test-batch',true);
    INSERT INTO anjia_catalog.project(key,name,city,district,batch_key)
      VALUES('project','示例花园','示例','北区','test-batch');
    INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,status,availability_verified,source_key,source_as_of,batch_key)
      VALUES('a','project','new_home_product','甲户型','示例','北区','active',true,'sale-a',now(),'test-batch'),
       ('b','project','new_home_product','乙户型','示例','北区','reference',false,'reference-b',now(),'test-batch');
    INSERT INTO anjia_catalog.media(sha256,file_id,mime,bytes,batch_key)
      VALUES(repeat('a',64),'cloud://sample/image','image/webp',500,'test-batch');
    INSERT INTO anjia_catalog.media_link(key,sha256,project_key,item_key,source_key,source_url,kind,batch_key)
      SELECT key,repeat('a',64),'project',key,source_key,'https://example.invalid/plan','floorplan','test-batch'
      FROM anjia_catalog.item;
  `);
  const appoint = async (p, organization = agency) =>
    (
      await ops.call("appoint", {
        receiver: p.bot,
        agency: organization,
        label: "示例接待",
        projectKey: "project",
      })
    ).id;
  const deskId = await appoint(receiver);
  const draft = {
    itemKey: "a",
    deskId,
    phase: "一期",
    layout: "甲户型",
    saleBatch: "样本批次",
    areaSqm: 98,
    totalWan: 368,
    priceBasis: "样本价单",
    scope: "一期甲户型",
    authorityRef: "授权演练",
    saleProof: "可售演练",
    validFrom: future(-10),
    validUntil: future(1440),
    saleUntil: future(720),
    timeoutMinutes: 30,
    updater: "项目专员",
    channel: "演练渠道",
  };
  const approve = (id) => ops.call("approve", { id, stage: "pending", reviewRef: "演练已核实" });
  const file = async (changes = {}) => (await ops.call("file", { ...draft, ...changes })).id;
  const offer = await file();
  const inquire = async (p = buyer, id = offer) => (await p.call("inquire", { id })).id;
  const verify = async (id) => {
    await receiver.change(id, "receive");
    await receiver.change(id, "verify", {
      visitAt: future(60),
      verificationRef: "可售已核实",
      meetingPoint: "接待台",
    });
  };
  const consent = async (id) =>
    buyer.change(id, "consent", { disclosure: (await buyer.read(id)).disclosure });
  return {
    db,
    rpc,
    service,
    person,
    buyer,
    receiver,
    ops,
    appoint,
    draft,
    deskId,
    file,
    approve,
    offer,
    inquire,
    verify,
    consent,
  };
}

test("D38–41: only reviewed products open, explicit consent and receipt precede the two participants' visit and independent ledger", async (t) => {
  const { db, ops, buyer, receiver, offer, approve, file, inquire, verify, consent } =
    await setup(t);
  assert.deepEqual((await buyer.panel("a")).offers, []);
  assert.deepEqual((await buyer.panel("b")).offers, []);
  await assert.rejects(inquire(), /暂不可咨询/);
  await assert.rejects(file({ itemKey: "b" }), /在售资料/);
  await assert.rejects(file({ saleProof: "" }), /核对/);
  await approve(offer);
  assert.equal((await buyer.panel("a")).offers[0].totalWan, 368);
  assert.equal((await ops.panel()).products.length, 1);
  const duplicate = await file();
  await assert.rejects(approve(duplicate), /复核/);
  const id = await inquire();
  assert.equal(await inquire(), id);
  assert.equal((await receiver.read(id)).state, "submitted");
  await assert.rejects(receiver.change(id, "submit"), /不允许/);
  await verify(id);
  const { disclosure } = await buyer.read(id);
  assert.equal(disclosure.recipient, agency);
  assert.ok(disclosure.fields.includes("到访时间"));
  assert.equal((await receiver.read(id)).report, undefined);
  await assert.rejects(
    buyer.change(id, "consent", { disclosure: { ...disclosure, purpose: "其他" } }),
    /重新核对/,
  );
  await assert.rejects(receiver.change(id, "submit"), /不允许/);
  await consent(id);
  const revision = (await receiver.read(id)).revision;
  const requestId = randomUUID();
  for (let n = 0; n < 2; n++)
    assert.deepEqual(await receiver.call("submit", { id, revision }, requestId), { id });
  await assert.rejects(receiver.call("show", { id, revision }, requestId), /其他请求/);
  assert.match((await receiver.read(id)).report.payload.reference, /^NH-[A-F0-9]{16}$/);
  assert.equal((await buyer.read(id)).state, "pending");
  await assert.rejects(buyer.change(id, "schedule"), /不允许/);
  await assert.rejects(receiver.change(id, "ack", { decision: "accepted", receipt: " " }), /核对/);
  await receiver.change(id, "ack", { decision: "accepted", receipt: "演练回执" });
  await buyer.change(id, "schedule");
  await assert.rejects(buyer.change(id, "arrive"), /不允许/);
  await db.query(
    "UPDATE soulmate_web.new_home_case SET visit_at=now()-interval '1 minute' WHERE id=$1",
    [id],
  );
  await receiver.change(id, "show");
  await assert.rejects(receiver.change(id, "arrive"), /不允许/);
  await assert.rejects(
    receiver.change(id, "finish", { outcome: "signed", settlementRef: "待核" }),
    /不允许/,
  );
  await buyer.change(id, "arrive");
  await receiver.change(id, "finish", { outcome: "signed", settlementRef: "待核" });
  const row = await ops.read(id);
  assert.equal(row.state, "ended");
  assert.equal(row.channel, "演练渠道");
  assert.equal(row.settlementRef, "待核");
  assert.equal(row.events.filter((e) => e.action === "submit").length, 1);
  assert.doesNotMatch(JSON.stringify(await buyer.panel()), /演练回执|待核|演练渠道|test-receiver/);
  for (const table of [
    "deal_commission",
    "commission_order",
    "subscription_order",
    "billing_matter",
    "deal_bill",
    "billing_receipt",
  ]) {
    if (
      !(
        await db.query("SELECT to_regclass($1) IS NOT NULL AS installed", [`soulmate_web.${table}`])
      ).rows[0].installed
    )
      continue;
    assert.equal(
      (await db.query(`SELECT count(*)::int AS n FROM soulmate_web.${table}`)).rows[0].n,
      0,
    );
  }
});

test("V29: transfer after timeout needs operator and same publisher, withdrawal immediately removes access", async (t) => {
  const { db, ops, buyer, receiver, person, offer, approve, appoint, inquire, service, file } =
    await setup(t);
  const next = await person("test-next", "broker");
  const foreign = await person("test-other", "broker", "sample", "其他机构");
  const stranger = await person("test-third", "buyer");
  const outside = await person("test-outside", "buyer", "other");
  const otherOps = await person("test-other-ops", "ops", "other");
  const live = await person("test-live", "buyer", null);
  const otherDesk = await appoint(foreign, "其他机构");
  const nextDesk = await appoint(next);
  await approve(offer);
  const otherOffer = await file({ deskId: otherDesk, phase: "二期" });
  await assert.rejects(approve(otherOffer), /存在冲突/);
  const id = await inquire();
  assert.deepEqual((await otherOps.panel()).cases, []);
  assert.deepEqual((await outside.panel("a")).offers, []);
  assert.deepEqual((await live.panel("a")).offers, []);
  assert.equal(await stranger.read(id), undefined);
  assert.equal(await next.read(id), undefined);
  await assert.rejects(
    service.dispatch(buyer.owner, { op: "newHome", input: { action: "ops" } }),
    /仅运营/,
  );
  await assert.rejects(buyer.call("inquire", { id: offer, phone: "hidden" }), /核对/);
  await assert.rejects(stranger.call("withdraw", { id, revision: 1 }), /无权/);
  await assert.rejects(foreign.call("receive", { id, revision: 1 }), /无权/);
  await assert.rejects(buyer.change(id, "transfer"), /不允许/);
  await db.query(
    "UPDATE soulmate_web.new_home_case SET due_at=now()-interval '1 minute' WHERE id=$1",
    [id],
  );
  assert.equal((await buyer.read(id)).timedOut, true);
  await assert.rejects(receiver.change(id, "receive"), /不允许/);
  await buyer.change(id, "transfer");
  assert.equal(await receiver.read(id), undefined);
  await assert.rejects(
    ops.change(id, "reassign", { deskId: otherDesk, handoffRef: "样本" }),
    /同一机构/,
  );
  await ops.change(id, "reassign", { deskId: nextDesk, handoffRef: "演练交接" });
  await assert.rejects(receiver.call("receive", { id, revision: 3 }), /无权/);
  await next.change(id, "receive");
  await assert.rejects(buyer.call("withdraw", { id, revision: 3 }), /已更新/);
  await buyer.change(id, "withdraw");
  assert.equal(await next.read(id), undefined);
  await assert.rejects(
    next.call("verify", {
      id,
      revision: 5,
      visitAt: future(60),
      verificationRef: "模拟",
      meetingPoint: "接待台",
    }),
    /不允许/,
  );
  assert.equal((await buyer.read(id)).state, "withdrawn");
});

test("V29: duplicate reporting and disputed visits go to operations, stop and staff loss close new and in-flight work", async (t) => {
  const { db, ops, buyer, receiver, offer, deskId, approve, inquire, verify, consent, file } =
    await setup(t);
  await approve(offer);
  const first = await inquire();
  await verify(first);
  await consent(first);
  await receiver.change(first, "submit");
  await buyer.change(first, "withdraw");
  await assert.rejects(
    receiver.call("ack", { id: first, revision: 6, receipt: "模拟", decision: "accepted" }),
    /不允许/,
  );
  const second = await inquire();
  await verify(second);
  await consent(second);
  await receiver.change(second, "submit");
  assert.equal((await receiver.read(second)).report, undefined);
  assert.equal((await ops.read(second)).conflict, "duplicate");
  await ops.change(second, "close", { resolutionRef: "归属复核" });
  const id = await inquire();
  await verify(id);
  await buyer.change(id, "dispute", { reason: "visit" });
  assert.deepEqual((await ops.read(id)).actions, ["close"]);
  await ops.change(id, "close", { resolutionRef: "到访复核" });
  const active = await inquire();
  await verify(active);
  await consent(active);
  await ops.call("stop", { id: offer, stage: "approved" });
  assert.deepEqual((await buyer.panel("a")).offers, []);
  assert.equal((await buyer.read(active)).available, false);
  await assert.rejects(receiver.change(active, "submit"), /不允许/);
  await assert.rejects(inquire(), /暂不可咨询/);
  await ops.change(active, "close", { resolutionRef: "停盘复核" });
  const replacement = await file({ phase: "二期" });
  await approve(replacement);
  const third = await inquire(buyer, replacement);
  await receiver.change(third, "receive");
  await ops.call("disable", { id: deskId });
  assert.equal(await receiver.read(third), undefined);
  await assert.rejects(inquire(buyer, replacement), /暂不可咨询/);
  await buyer.change(third, "withdraw");
  const { rows } = await db.query(
    "SELECT count(*)::int AS total FROM soulmate_web.new_home_case WHERE submitted_at IS NOT NULL",
  );
  assert.equal(rows[0].total, 1);
});

test("D39: obsolete proof, unavailable media, expiry and inactive catalog batches fail closed", async (t) => {
  const { db, buyer, offer, approve, inquire, file, receiver } = await setup(t);
  await assert.rejects(file({ validUntil: future(-1) }), /授权期限/);
  await approve(offer);
  for (const [off, on] of [
    ["UPDATE anjia_catalog.batch SET active=false", "UPDATE anjia_catalog.batch SET active=true"],
    [
      "UPDATE anjia_catalog.item SET availability_verified=false WHERE key='a'",
      "UPDATE anjia_catalog.item SET availability_verified=true WHERE key='a'",
    ],
    [
      "UPDATE anjia_catalog.media_link SET kind='exterior'",
      "UPDATE anjia_catalog.media_link SET kind='floorplan'",
    ],
    [
      "UPDATE soulmate_web.new_home_offer SET sale_until=now()",
      "UPDATE soulmate_web.new_home_offer SET sale_until=now()+interval '1 hour'",
    ],
    [
      "UPDATE soulmate_web.new_home_offer SET valid_until=now()",
      "UPDATE soulmate_web.new_home_offer SET valid_until=now()+interval '1 day'",
    ],
  ]) {
    await db.exec(off);
    assert.deepEqual((await buyer.panel("a")).offers, []);
    await assert.rejects(inquire(), /暂不可咨询/);
    await db.exec(on);
    assert.equal((await buyer.panel("a")).offers.length, 1);
  }
  if (
    (await db.query("SELECT to_regclass('soulmate_web.identity_review') IS NOT NULL AS ok")).rows[0]
      .ok
  ) {
    await db.query("UPDATE soulmate_web.identity_review SET status='revoked' WHERE actor=$1", [
      receiver.actor,
    ]);
    assert.equal((await buyer.panel("a")).offers.length, 0);
    await assert.rejects(inquire(), /暂不可咨询/);
    await db.query("UPDATE soulmate_web.identity_review SET status='verified' WHERE actor=$1", [
      receiver.actor,
    ]);
    await db.query(
      "UPDATE anjia_workbench.broker SET cert_valid_until='2000-01-01' WHERE account_id=$1",
      [receiver.actor],
    );
    assert.equal((await buyer.panel("a")).offers.length, 0);
    await db.query(
      "UPDATE anjia_workbench.broker SET cert_valid_until='2099-01-01' WHERE account_id=$1",
      [receiver.actor],
    );
  }
  await db.exec("UPDATE anjia_catalog.item SET source_as_of=now() WHERE key='a'");
  await assert.rejects(inquire(), /暂不可咨询/);
  const { rows } =
    await db.query(`SELECT has_function_privilege('anon','public.soulmate_web_call(text,text,jsonb,uuid)','execute') AS anon,
    has_function_privilege('service_role','soulmate_web.new_home_call(text,jsonb,uuid)','execute') AS direct,
    has_table_privilege('authenticated','soulmate_web.new_home_case','select') AS raw`);
  assert.deepEqual(rows[0], { anon: false, direct: false, raw: false });
});

test("K15 mini component submits only after confirmation, reloads scoped cards and drives reception through the real dispatcher", async (t) => {
  const { service, buyer, receiver, offer, approve, db } = await setup(t);
  const { outputFiles } = await build({
    entryPoints: [
      new URL("../../../apps/miniprogram/src/components/new-home/index.ts", import.meta.url)
        .pathname,
    ],
    bundle: true,
    write: false,
    platform: "neutral",
    format: "cjs",
    define: { __SOULMATE_HTTP_AUTH__: "false", __SOULMATE_FUNCTION__: JSON.stringify("sample") },
  });
  const mount = async (user, itemKey = "") => {
    let definition;
    const requests = [];
    const dialogs = [];
    const wx = {
      getRandomValues: () => ({
        randomValues: Uint8Array.from(Buffer.from(randomUUID().replaceAll("-", ""), "hex")).buffer,
      }),
      cloud: {
        callFunction: async ({ data }) => {
          requests.push(data.input.action);
          return { result: { data: await service.dispatch(user.owner, data) } };
        },
      },
      showModal: (dialog) => {
        dialogs.push(dialog);
        return { confirm: wx.ok };
      },
      setClipboardData: ({ data }) => {
        wx.copied = data;
      },
      ok: true,
    };
    vm.runInNewContext(outputFiles[0].text, {
      wx,
      Component: (def) => {
        definition = def;
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
    });
    const instance = {
      ...definition.methods,
      _version: 0,
      data: definition.data,
      properties: { assistantId: user.bot, itemKey },
      setData(changes) {
        Object.assign(this.data, changes);
      },
    };
    await instance.load();
    assert.equal(instance.data.error, "");
    return { instance, wx, requests, dialogs };
  };
  await approve(offer);
  const reference = await mount(buyer, "b");
  assert.equal(reference.instance.data.rows.length, 0);
  const buyerUi = await mount(buyer, "a");
  const b = buyerUi.instance;
  assert.equal(b.data.rows[0].buttons[0].key, "inquire");
  buyerUi.wx.ok = false;
  await b.confirm(offer, "inquire", {});
  assert.deepEqual(buyerUi.requests, ["list"]);
  buyerUi.wx.ok = true;
  await b.confirm(offer, "inquire", {});
  assert.deepEqual(buyerUi.requests, ["list", "inquire", "list"]);
  const id = b.data.rows[0].id;
  const staffUi = await mount(receiver);
  const staff = staffUi.instance;
  await staff.confirm(id, "receive", {});
  const date = new Date(Date.now() + 9 * 3600000).toISOString();
  await staff.confirm(id, "verify", {
    ref: "模拟核实",
    meetingPoint: "接待台",
    date: date.slice(0, 10),
    time: date.slice(11, 16),
  });
  await b.load();
  assert.equal(b.data.rows[0].buttons[0].key, "consent");
  await b.confirm(id, "consent", {});
  assert.match(buyerUi.dialogs.at(-1).content, /示例接待机构.*本次到访报备/s);
  await staff.load();
  await staff.confirm(id, "submit", {});
  assert.equal(staff.data.rows[0].canCopy, true);
  await staff.copy({ currentTarget: { dataset: { id } } });
  assert.match(staffUi.wx.copied, /演练 · 示例接待机构/);
  await staff.confirm(id, "ack", { choice: "accepted", ref: "回执样本" });
  await b.load();
  await b.confirm(id, "schedule", {});
  await db.query(
    "UPDATE soulmate_web.new_home_case SET visit_at=now()-interval '1 minute' WHERE id=$1",
    [id],
  );
  await b.load();
  await b.confirm(id, "arrive", {});
  await staff.load();
  await staff.confirm(id, "show", {});
  await staff.confirm(id, "finish", { choice: "interested", ref: "待核" });
  assert.equal(staff.data.rows[0].status, "已结束 · 有意向");
  assert.equal(staff.data.rows[0].buttons.length, 0);
});
