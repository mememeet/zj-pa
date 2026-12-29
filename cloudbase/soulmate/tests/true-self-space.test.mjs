import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service");
const { secretBox } = require("../functions/soulmate/provider");
const { inspectListingForBuyer } = require("../functions/soulmate/direct-connect");

test("instant listing without upfront deed, deferred deed verification, and buyer safety reminder", async (t) => {
  const { db, rpc } = await database({ identity: "fresh" });
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 7).toString("base64"));
  const service = createService({ rpc, box });

  const owner = "instant-seller-owner";
  await rpc(owner, "bootstrap");
  const seller = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  await rpc(owner, "acceptCharter", { version: "v3", agreed: true });

  // Save draft directly without any deed or real_name KYC
  await service.dispatch(owner, {
    op: "business",
    requestId: randomUUID(),
    input: {
      assistantId: seller,
      channel: "journey",
      action: "draftCreate",
      label: "保存房屋草稿",
      input: {
        data: {
          title: "浦东示例花苑",
          city: "上海",
          area: "浦东",
          rooms: "三房两厅",
          facts: "98平 南北通透",
          price: 520,
        },
      },
    },
  });
  const before = await rpc(owner, "state", { assistantId: seller });
  const draft = before.journeys.drafts[0];
  assert.ok(draft);

  // Submit listing without evidence_ref and without real_name KYC -> immediately published!
  await service.dispatch(owner, {
    op: "business",
    requestId: randomUUID(),
    input: {
      assistantId: seller,
      channel: "journey",
      action: "draftSubmit",
      label: "已上架房屋",
      input: {
        draft: draft.id,
        revision: draft.revision,
        review: {
          title: "浦东示例花苑",
          city: "上海",
          area: "浦东",
          rooms: "三房两厅",
          facts: "98平 南北通透",
          price: 520,
        },
        data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
      },
    },
  });

  const afterPublish = await rpc(owner, "state", { assistantId: seller });
  assert.equal(afterPublish.business.list.length, 1);
  const listing = afterPublish.business.list[0];
  assert.equal(listing.status, "published");
  assert.equal(listing.deedVerified, false);

  // Buyer inspection warns about unverified deed
  const reportBefore = inspectListingForBuyer({ listing });
  assert.equal(reportBefore.deedVerified, false);
  assert.match(reportBefore.safetyReminder, /产权证/);

  // Deferred deed upload flips deedVerified to true
  const deedRes = await service.dispatch(owner, {
    op: "sellerMarket",
    requestId: randomUUID(),
    input: {
      assistantId: seller,
      action: "deed",
      listing: listing.id,
      revision: listing.revision,
      evidenceRef: "沪(2026)浦字不动产权第001号",
    },
  });
  assert.equal(deedRes.deedVerified, true);

  const afterDeed = await rpc(owner, "state", { assistantId: seller });
  assert.equal(afterDeed.business.list[0].deedVerified, true);

  const reportAfter = inspectListingForBuyer({ listing: afterDeed.business.list[0] });
  assert.equal(reportAfter.deedVerified, true);
  assert.match(reportAfter.verified.join(" "), /不动产权证/);
});

test("True Self Space L2 cross-user matching and real-name gated direct room across open domains", async (t) => {
  const { db, rpc } = await database({ identity: "fresh" });
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 9).toString("base64"));
  const defaultConnection = async () => ({
    settings: { model: "mock", baseUrl: "http://mock" },
    encryptedSecret: box.seal("mock-key"),
  });
  const complete = async () =>
    JSON.stringify({
      reply: "莫干山周末两晚非常适合轻度假，我已帮你整理进真我空间。",
      item: {
        kind: "need",
        title: "周末想去莫干山住两晚民宿",
        summary: "预算每晚800以内，安静带山景",
        city: "湖州",
        tags: ["莫干山", "民宿"],
      },
    });
  const service = createService({ rpc, box, complete, defaultConnection });

  const alice = "space-alice";
  const bob = "space-bob";
  await rpc(alice, "bootstrap");
  await rpc(bob, "bootstrap");

  // 1. Alice chats in 'play' domain -> AI extracts private item into True Self Space
  const chatRes = await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "chat", domain: "play", text: "周末想去莫干山住两天安静的民宿，预算800左右" },
  });
  assert.equal(chatRes.items.length, 1);
  assert.equal(chatRes.items[0].visibility, "private");
  assert.equal(chatRes.items[0].kind, "need");
  const aliceItemId = chatRes.items[0].id;

  // Publishing requires charter consent
  await assert.rejects(
    service.dispatch(alice, {
      op: "space",
      requestId: randomUUID(),
      input: { action: "setVisibility", id: aliceItemId, visibility: "published" },
    }),
    /公约/,
  );

  await rpc(alice, "acceptCharter", { version: "v3", agreed: true });
  await rpc(bob, "acceptCharter", { version: "v3", agreed: true });

  await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "setVisibility", id: aliceItemId, visibility: "published" },
  });

  // 2. Bob publishes a complementary offer in 'play'
  const bobCreated = await service.dispatch(bob, {
    op: "space",
    requestId: randomUUID(),
    input: {
      action: "upsertItem",
      domain: "play",
      kind: "offer",
      title: "莫干山竹林静谧民宿",
      summary: "周末780/晚含双早，推窗见竹林",
      city: "湖州",
      tags: ["莫干山", "民宿"],
      visibility: "published",
    },
  });
  const bobItemId = bobCreated.item.id;

  // 3. Alice lists space -> immediately sees Bob's matched offer
  const listed = await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "list", domain: "play" },
  });
  assert.equal(listed.matches.length, 1);
  assert.equal(listed.matches[0].peerItemId, bobItemId);
  assert.equal(listed.matches[0].score, 100);

  // 4. Connecting requires real_name (eID)
  await assert.rejects(
    service.dispatch(alice, {
      op: "space",
      requestId: randomUUID(),
      input: { action: "connect", myItemId: aliceItemId, peerItemId: bobItemId },
    }),
    /实名/,
  );

  // Grant real_name verification to Alice & Bob
  for (const who of [alice, bob]) {
    const actorRow = await db.query("SELECT soulmate_web.principal($1) AS actor", [who]);
    await db.query(
      `INSERT INTO soulmate_web.identity_review(namespace,actor,capability,status,decided_at,valid_until,evidence_ref)
       VALUES('anjia',$1,'real_name','verified',now(),now()+interval '30 days',gen_random_uuid())`,
      [actorRow.rows[0].actor],
    );
  }

  // 5. Connect & exchange messages
  const conn = await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: {
      action: "connect",
      myItemId: aliceItemId,
      peerItemId: bobItemId,
      greeting: "你好，这周末还有空房吗？",
    },
  });
  assert.ok(conn.roomId);

  await service.dispatch(bob, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "sendMessage", roomId: conn.roomId, body: "有的，两晚可以给您优惠。" },
  });

  const msgs = await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "roomMessages", roomId: conn.roomId },
  });
  assert.equal(msgs.messages.length, 2);
  assert.equal(msgs.messages[0].mine, true);
  assert.equal(msgs.messages[1].mine, false);

  // 6. Close room
  const closed = await service.dispatch(alice, {
    op: "space",
    requestId: randomUUID(),
    input: { action: "closeRoom", roomId: conn.roomId },
  });
  assert.equal(closed.status, "closed");
});
