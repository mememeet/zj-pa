import assert from "node:assert/strict";
import { test } from "node:test";
import { resaleScenario } from "./resale-scenario.mjs";

async function setup(t) {
  const g = await resaleScenario();
  t.after(() => g.db.close());
  return g;
}
const cards = async (person) => (await person.overview()).leads;
const decide = (person, card, choice) =>
  person.call("brokerMatch", {
    action: "leadDecision",
    leadId: card.id,
    version: card.version,
    choice,
  });
const notices = async (g, person) =>
  (await g.rpc(person.owner, "systemMessages")).items.filter(
    (m) => m.event_code === "resale_match",
  );
const change = async (g, person) =>
  (
    await g.db.query("SELECT revision FROM public.soulmate_web_signal WHERE owner_id=$1", [
      person.owner,
    ])
  ).rows[0].revision;
const share = (g, source, enabled, recommendationVersion = 1) =>
  g.B.mandate("recommendations", {
    source,
    revision: 1,
    enabled,
    recommendationVersion,
    syncShare: true,
  });

test("published without deed: alert only matching assistant, deduplicate, then retire on contact", async (t) => {
  const g = await setup(t);
  const { B, S, C } = g;
  const sibling = (await g.rpc(B.owner, "createAssistant", { role: "buyer" })).assistant.id;
  await g.demand();
  const before = await change(g, B);
  const listing = await g.publish(await g.draft());
  assert.ok((await change(g, B)) > before);
  assert.equal((await cards(B)).length, 1);
  assert.equal((await cards(S)).length, 0);
  assert.equal((await cards(C)).length, 0);
  assert.equal(
    (await B.call("brokerMatch", { assistantId: sibling, action: "overview" })).leads.length,
    0,
  );
  assert.equal((await notices(g, B))[0].target.assistantId, B.assistantId);
  await g.db.query("UPDATE anjia.listing SET status=status WHERE id=$1", [listing]);
  assert.equal((await notices(g, B)).length, 1);
  await B.call("directConnect", {
    action: "requestFromBuyer",
    listingId: listing,
    listingRevision: 1,
    question: "方便周六看房吗？",
  });
  assert.equal((await cards(B)).length, 0);
  assert.equal((await notices(g, B)).length, 0);
  assert.equal((await S.direct()).connects.length, 1);
  assert.deepEqual((await S.direct()).connects[0].demand.summary, {});
});

test("reverse order: seller needs explicit sharing, buyer can dismiss, hard ceiling survives summary", async (t) => {
  const g = await setup(t);
  const { B, S } = g;
  await g.publish(await g.draft(601));
  const l = await g.publish(await g.draft(600));
  const d = await g.demand("总价不超过600万");
  assert.equal((await B.direct()).demandSummary.budget, "总价不超过600万");
  assert.deepEqual(
    (await cards(B)).map((x) => x.listingId),
    [l],
  );
  assert.equal((await cards(S)).length, 0);
  await B.call("directConnect", { action: "toggleSellerShare", sellerVisible: true });
  assert.equal((await cards(S)).length, 1);
  await B.call("directConnect", { action: "toggleSellerShare", sellerVisible: false });
  assert.equal((await cards(S)).length, 0);
  await B.call("directConnect", {
    action: "skipCandidate",
    listingId: l,
    listingRevision: 1,
    demandId: d,
    demandRevision: 1,
  });
  assert.equal((await notices(g, B)).length, 0);
});

test("accepted buyer mandate: scoped self-sales, no grant to a bystander, two independent decisions", async (t) => {
  const g = await setup(t);
  const { B, S, C, D } = g;
  const b = await g.demand();
  await g.assign(b);
  await g.publish(await g.draft(520), false);
  assert.equal((await cards(C)).length, 0);
  const l = await g.publish(await g.draft());
  const [first] = await cards(C);
  assert.equal(first.listingId, l);
  assert.equal((await cards(D)).length, 0);
  assert.equal((await notices(g, B)).length, 0);
  assert.equal((await notices(g, C)).length, 1);
  await assert.rejects(decide(D, first, "recommend"));
  await assert.rejects(decide(C, first, "introduce"));
  await decide(C, first, "recommend");
  assert.equal((await cards(S)).length, 0);
  const [question] = await cards(B);
  await decide(B, question, "allow");
  await assert.rejects(decide(B, question, "allow"));
  assert.equal((await cards(S)).length, 0);
  await decide(C, (await cards(C))[0], "introduce");
  assert.equal((await cards(S))[0].needs.budget, undefined);
  await decide(S, (await cards(S))[0], "allow");
  for (const person of [B, S, C]) assert.equal((await cards(person))[0].stage, "ready");
  await S.call("business", {
    channel: "business",
    action: "unlist",
    input: { listing: l, revision: 1 },
    label: "下架房源",
  });
  assert.equal((await cards(C)).length, 0);
});

test("seller exclusive: no private lead, delivery during exclusivity, decline blocks introduction and share can be stopped", async (t) => {
  const g = await setup(t);
  const { B, S, C } = g;
  const l = await g.publish(await g.draft());
  await g.assign(l, S, C, true);
  const b = await g.demand();
  assert.equal((await cards(C)).length, 0);
  await share(g, b, true);
  assert.equal((await cards(B)).length, 0);
  const [lead] = await cards(C);
  assert.equal(lead.sells, true);
  await decide(C, lead, "recommend");
  await decide(S, (await cards(S))[0], "decline");
  assert.equal((await cards(C))[0].stage, "declined");
  await assert.rejects(decide(C, (await cards(C))[0], "introduce"));
  await share(g, b, false, 2);
  assert.equal((await cards(C)).length, 0);
  const { rows } = await g.db.query("SELECT id FROM anjia.handoff WHERE closed_at IS NULL");
  assert.equal(rows.length, 0);
});

for (const dual of [false, true])
  test(
    dual
      ? "same agent: one pair with two grants"
      : "different exclusive agents cannot see the other assignment",
    async (t) => {
      const g = await setup(t);
      const { B, S, C, D } = g;
      await g.assign(await g.demand(), B, C, true);
      const l = await g.publish(await g.draft());
      const [old] = await cards(C);
      await g.assign(l, S, dual ? C : D, true);
      await assert.rejects(decide(C, old, "recommend"));
      assert.equal((await cards(C)).length, dual ? 1 : 0);
      assert.equal((await cards(D)).length, 0);
      if (dual) {
        const [pair] = await cards(C);
        assert.ok(pair.buys && pair.sells);
        await decide(C, pair, "recommend");
        await decide(B, (await cards(B))[0], "decline");
        assert.equal((await cards(S)).length, 0);
      }
    },
  );

test("an explicit no, unrelated areas and new-home requests produce no assigned agent card", async (t) => {
  const g = await setup(t);
  const b = await g.demand();
  await g.assign(b);
  await g.publish(await g.draft(), false);
  assert.equal((await cards(g.C)).length, 0);
  const criteria = { city: "杭州", rooms: "三房", area: "西湖边上", budget: "总价600万左右" };
  const listing = { city: "杭州", area: "西湖边上", rooms: "三房两厅", price: 550 };
  for (const [query, item, expected] of [
    [criteria, listing, false],
    [criteria, { ...listing, price: 600 }, true],
    [{ ...criteria, kind: "新房" }, { ...listing, price: 600 }, false],
    [criteria, { ...listing, price: 600, area: "西湖区其他板块" }, false],
    [criteria, { ...listing, price: 600, rooms: "两室" }, false],
  ]) {
    const { rows } = await g.db.query("SELECT soulmate_web.resale_fits($1,$2) ok", [query, item]);
    assert.equal(rows[0].ok, expected);
  }
});

test("seller contact protection ends exactly at hour 72 and is independent of the ordinary mandate", async (t) => {
  const g = await setup(t);
  const l = await g.publish(await g.draft());
  await g.assign(l, g.S, g.C, true);
  const b = await g.demand();
  await share(g, b, true);
  for (const offset of [1, 0, -1]) {
    const results = await g.db.exec(`
    UPDATE soulmate_web.mandate_exclusive SET
      accepted_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
      confirmed_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
      started_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
      expires_at=statement_timestamp()+interval '${offset} seconds';
    SELECT soulmate_web.exclusive_hidden('seller','${l}'::uuid) hidden;
  `);
    assert.equal(results.at(-1).rows[0].hidden, offset > 0);
    assert.equal((await cards(g.C)).length, 1);
  }
});

test("turning off broker visibility retires an existing card and invalidates the old action", async (t) => {
  const g = await setup(t);
  await g.assign(await g.demand());
  const listing = await g.publish(await g.draft());
  const [candidate] = await cards(g.C);
  for (const brokerVisible of [true, false]) {
    await g.S.call("sellerMarket", {
      action: "visibility",
      listing,
      revision: 1,
      consentVersion: brokerVisible ? 0 : 1,
      brokerVisible,
    });
  }
  assert.equal((await cards(g.C)).length, 0);
  await assert.rejects(decide(g.C, candidate, "recommend"));
});

test("release only ends exclusivity. Revocation ends the broker's task", async (t) => {
  const g = await setup(t);
  const b = await g.demand();
  const ref = await g.assign(b, g.B, g.C, true);
  await g.publish(await g.draft());
  const [card] = await cards(g.C);
  await g.B.mandate("releaseExclusive", ref);
  assert.deepEqual(
    (await cards(g.C)).map((c) => c.id),
    [card.id],
  );
  await g.B.mandate("revoke", { id: ref.id, revision: 1 });
  assert.equal((await cards(g.C)).length, 0);
  await assert.rejects(decide(g.C, card, "recommend"));
  assert.equal((await cards(g.B)).length, 1);
});
