import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

test("D42 / V30 live system inbox", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const { dispatch } = createService({ rpc });
  const buyer = "notice-buyer",
    seller = "notice-seller";
  const inbox = (who = buyer) => dispatch(who, { op: "systemMessages" });
  const read = (who, id) =>
    dispatch(who, { op: "markSystemMessagesRead", input: id ? { id } : { all: true } });
  const get = async (who, code) => (await inbox(who)).items.find((x) => x.event_code === code);
  const bot = (await rpc(buyer, "createAssistant", { role: "buyer" })).assistant.id;
  const other = (await rpc(seller, "createAssistant", { role: "seller" })).assistant.id;
  const [{ b, s }] = (
    await db.query("SELECT soulmate_web.principal($1) b,soulmate_web.principal($2) s", [
      buyer,
      seller,
    ])
  ).rows;
  const [d, l, j, c, mt, deal] = Array.from({ length: 6 }, () => randomUUID());
  await db.exec(`
    INSERT INTO anjia.demand(id,owner_id) VALUES('${d}','${b}');
    INSERT INTO anjia.demand_version VALUES('${d}',1,'{"city":"示例","area":"北区","rooms":"三居"}',now());
    INSERT INTO anjia.listing(id,seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
      VALUES('${l}','${s}','示例','北区','示例房屋','三房',500,now(),'published');
    INSERT INTO anjia.journey(id,listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,status,data)
      VALUES('${j}','${l}','${d}','${b}','${s}',1,1,'connected','{"conversation_open":true}');
    INSERT INTO soulmate_web.workspace_record VALUES
      ('${buyer}','demand','${d}','${bot}'),('${seller}','listing','${l}','${other}'),
      ('${buyer}','case','${j}','${bot}'),('${seller}','case','${j}','${other}');
    INSERT INTO soulmate_web.direct_connect(id,room,initiated_by,buyer_bot,buyer_id,buyer_owner,
      seller_bot,seller_id,seller_owner,listing_id,listing_revision,demand_id,demand_revision,city)
      VALUES('${c}','live','buyer','${bot}','${b}','${buyer}','${other}','${s}','${seller}','${l}',1,'${d}',1,'示例');
  `);
  await t.test("an invitation disappears for the side that handled it", async () => {
    const invite = await get(seller, "connect_invitation");
    assert.equal(invite.target.assistantId, other);
    assert.equal(await get(buyer, "connect_invitation"), undefined);
    await db.exec(
      `UPDATE soulmate_web.direct_connect SET status='open',case_id='${j}' WHERE id='${c}'`,
    );
    assert.equal((await read(seller, invite.id)).opened, null);
  });
  await t.test(
    "a counterproposal displaces ordinary updates and replaces the previous version",
    async () => {
      await db.exec(`INSERT INTO soulmate_web.direct_meetup(id,connect_id,case_id,room,title,scheduled_at,place,proposed_by,buyer_confirmed)
      VALUES('${mt}','${c}','${j}','live','看房',now()+interval '1 day','门口','buyer',true)`);
      const request = await get(seller, "appointment_request");
      assert.equal(request.priority, "action");
      assert.equal(await get(buyer, "appointment_request"), undefined);
      await db.exec(`UPDATE soulmate_web.direct_meetup SET revision=2,proposed_by='seller',status='countered',
      buyer_confirmed=false,seller_confirmed=true,scheduled_at=now()+interval '2 days';
      INSERT INTO anjia.system_message(account_id,category,title,body,event_code,meta)
      SELECT '${b}','trade','新候选','不展示此段','new_candidate',
        jsonb_build_object('version',1,'demandId','${d}','listingId','${l}') FROM generate_series(1,3);
      INSERT INTO anjia.system_message(account_id,category,title,body,event_code,meta)
      VALUES('${b}','trade','更新','其他','candidate_update','{"version":1,"demandId":"${d}","listingId":"${l}"}')`);
      assert.equal((await read(seller, request.id)).opened, null);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int n FROM anjia.system_message WHERE event_code='new_candidate'",
          )
        ).rows[0].n,
        1,
      );
      const box = await inbox();
      const item = box.items[0];
      assert.equal(item.priority, "urgent");
      assert.equal(item.event_code, "appointment_changed");
      assert.deepEqual(item.target, {
        kind: "direct_connect",
        id: c,
        caseId: j,
        assistantId: bot,
        appointmentId: mt,
      });
      assert.equal(box.items.filter((x) => x.target?.kind === "properties").length, 1);
      assert.doesNotMatch(JSON.stringify(box), /不展示此段/);
      assert.equal((await rpc(buyer, "bootstrap")).system_messages.latest_unread.id, item.id);
      assert.equal((await read(seller, item.id)).opened, null);
      assert.ok((await read(buyer, item.id)).opened.read_at);
      assert.ok((await get(buyer, item.event_code)).read_at);
      assert.equal((await read(buyer)).unread_count, 0);
      await db.exec(
        "UPDATE soulmate_web.direct_meetup SET revision=3, scheduled_at=now()+interval '3 days'",
      );
      const next = await get(buyer, item.event_code);
      assert.notEqual(next.id, item.id);
      assert.equal(next.read_at, null);
      await db.exec(
        "UPDATE soulmate_web.direct_meetup SET status='confirmed',buyer_confirmed=true",
      );
      assert.equal((await read(buyer, next.id)).opened, null);
      assert.ok(await get(buyer, "appointment_confirmed"));
      await db.exec("UPDATE soulmate_web.direct_meetup SET status='canceled',ended_by='seller'");
      assert.equal((await inbox()).latest_unread.event_code, "appointment_canceled");
      assert.equal(await get(seller, "appointment_canceled"), undefined);
      await db.exec("UPDATE soulmate_web.direct_meetup SET scheduled_at=now()-interval '1 hour'");
      assert.equal(await get(buyer, "appointment_canceled"), undefined);
    },
  );
  await t.test("only a live case and a current grant allow an appointment reminder", async () => {
    await db.exec(`UPDATE anjia.journey SET data=data||jsonb_build_object('appointment',jsonb_build_object(
      'time',now()+interval '1 day','revision',1,'buyer_confirmed',true,'seller_confirmed',false,
      'status','proposed','proposed_by','buyer'))`);
    const message = await get(seller, "appointment_request");
    assert.equal(message.target.kind, "case");
    await db.exec(
      `UPDATE anjia.journey SET data=jsonb_set(data,'{appointment,proposed_by}','"broker"')`,
    );
    assert.equal((await read(seller, message.id)).opened, null);
    await db.exec(
      `UPDATE anjia.journey SET data=jsonb_set(data,'{appointment,proposed_by}','"buyer"')||'{"visit_seller":"done"}'`,
    );
    assert.equal(await get(seller, "appointment_request"), undefined);
  });
  await t.test(
    "joint meetups respect the combination and expire when either grant ends",
    async () => {
      const broker = "notice-broker";
      const agent = (await rpc(broker, "createAssistant", { role: "broker" })).assistant.id;
      const [{ actor }] = (await db.query("SELECT soulmate_web.principal($1) actor", [broker]))
        .rows;
      const handoff = randomUUID(),
        match = randomUUID(),
        mandate = randomUUID();
      await db.exec(`INSERT INTO anjia.broker(account_id,name,city,organization,status,verification_ref)
        VALUES('${actor}','示例经纪','示例','示例机构','approved','sample');
      INSERT INTO soulmate_web.workspace_record VALUES('${broker}','case','${j}','${agent}');
      INSERT INTO soulmate_web.seller_access(isolated,listing_id,revision,assistant_id,broker_visible,consent_version)
        VALUES(false,'${l}',1,'${other}',true,1);
      INSERT INTO anjia.handoff(id,demand_id,revision,city,audience,summary,questions,confirmed_by)
        VALUES('${handoff}','${d}',1,'示例','approved_city_brokers','{}','[]','${b}');
      INSERT INTO soulmate_web.mandate_recommendation VALUES
        ('live','buyer','${d}',1,'${bot}',1,true,now()),('live','seller','${l}',1,'${other}',1,true,now());
      INSERT INTO soulmate_web.broker_match(id,room,broker_bot,broker_id,broker_owner,buyer_bot,buyer_id,buyer_owner,
        seller_bot,seller_id,seller_owner,listing_id,listing_revision,consent_version,demand_id,demand_revision,handoff_id,city,status,case_id)
        VALUES('${match}','live','${agent}','${actor}','${broker}','${bot}','${b}','${buyer}','${other}','${s}','${seller}',
          '${l}',1,1,'${d}',1,'${handoff}','示例','open','${j}');
      INSERT INTO anjia.journey_grant(case_id,side,client_id,broker_id,fields,accepted_at,expires_at) VALUES
        ('${j}','buyer','${b}','${actor}','{"city":"示例"}',now(),now()+interval '1 day'),
        ('${j}','seller','${s}','${actor}','{"city":"示例"}',now(),now()+interval '1 day');
      UPDATE anjia.journey SET data=jsonb_build_object('conversation_open',true,'joint_buyer',true,'joint_seller',true,
        'joint_grants',(SELECT string_agg(id::text||':'||accepted_at::text,',' ORDER BY id) FROM anjia.journey_grant));
      INSERT INTO soulmate_web.group_meetup(match_id,case_id,room,combination,title,scheduled_at,place,proposed_by,broker_confirmed)
        VALUES('${match}','${j}','live','broker_buyer','约看',now()+interval '1 hour','门口','broker',true)`);
      const item = await get(buyer, "appointment_request");
      assert.equal(item.target.kind, "broker_match");
      assert.equal(item.target.id, match);
      assert.equal(await get(seller, "appointment_request"), undefined);
      assert.equal(await get(broker, "appointment_request"), undefined);
      await db.exec(
        "UPDATE anjia.journey_grant SET ended_at=now(),end_reason='revoked' WHERE side='seller'",
      );
      assert.equal((await read(buyer, item.id)).opened, null);
      await db.exec(`INSERT INTO soulmate_web.mandate(id,room,principal_bot,broker_bot,broker_id,client_no,kind,source_id,
       revision,consent_version,scope,prepared_at,posted_at) VALUES
       ('${mandate}','live','${bot}','${agent}','${actor}',1,'buyer','${d}',1,0,'post',now(),now());
      INSERT INTO soulmate_web.mandate_response(mandate_id,listing_id,listing_revision,seller_bot)
        VALUES('${mandate}','${l}',1,'${other}')`);
      const candidate = await get(buyer, "candidate_update");
      assert.equal(candidate.target.kind, "demand");
      assert.ok(candidate.read_at, "a new response on a read revision cannot reopen its prompt");
      const pending = await get(broker, "mandate_accept");
      assert.equal(pending.target.kind, "broker");
      await db.exec("UPDATE soulmate_web.mandate SET revoked_at=now()");
      assert.equal((await read(broker, pending.id)).opened, null);
    },
  );
  await t.test("current deal decisions and due bills retire when handled or paused", async () => {
    await db.exec(`INSERT INTO soulmate_web.deal_commission(id,room,target_kind,target_id,case_id,
        buyer_bot,buyer_owner,seller_bot,seller_owner,buyer_applies,deal_price_wan,commission_cents,proposed_by,seller_confirmed)
      VALUES('${deal}','live','direct_connect','${c}','${j}','${bot}','${buyer}','${other}','${seller}',true,500,500000,'seller',true)`);
    const ask = await get(buyer, "deal_confirmation");
    assert.equal(ask.target.id, c);
    assert.equal(await get(seller, "deal_confirmation"), undefined);
    await db.exec(`UPDATE soulmate_web.deal_commission SET buyer_confirmed=true,status='confirmed_unpaid';
      INSERT INTO soulmate_web.deal_bill(deal_id,version,side,owner_id,amount_cents,status,issued_at,available_at,due_at)
       VALUES('${deal}',1,'buyer','${buyer}',500000,'unpaid',now(),now(),now()+interval '5 hours')`);
    assert.equal((await read(buyer, ask.id)).opened, null);
    const bill = await get(buyer, "deal_bill_due");
    assert.equal(bill.target.kind, "direct_connect");
    assert.equal(await get(seller, "deal_bill_due"), undefined);
    await read(buyer, bill.id);
    assert.ok((await get(buyer, "deal_bill_due")).read_at);
    await db.exec("UPDATE soulmate_web.deal_bill SET status='paused',paused_at=now()");
    assert.equal((await read(buyer, bill.id)).opened, null);
  });
});
