import { randomUUID } from "node:crypto";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

export async function resaleScenario() {
  const { db, rpc } = await database();
  const service = createService({ rpc });
  const actors = {};
  for (const [key, role] of Object.entries({ B: "buyer", S: "seller", C: "broker", D: "broker" })) {
    const owner = "resale-" + key;
    await rpc(owner, "bootstrap");
    await rpc(owner, "acceptCharter", { version: "v3", agreed: true });
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    const actor = (await db.query("SELECT soulmate_web.principal($1) AS id", [owner])).rows[0].id;
    if (role === "broker") {
      await db.query(
        "INSERT INTO anjia.broker(account_id,name,city,status,verification_ref) VALUES($1,$2,'杭州','approved','sample')",
        [actor, "经纪人" + key],
      );
    }
    const call = (op, input) =>
      service.dispatch(owner, { op, input: { assistantId, ...input }, requestId: randomUUID() });
    const mandate = (action, input) => call("mandates", { action, agreed: true, ...input });
    actors[key] = {
      actor,
      owner,
      assistantId,
      call,
      mandate,
      overview: () => call("brokerMatch", { action: "overview" }),
      direct: () => call("directConnect", { action: "overview" }),
    };
  }
  const { B, S, C } = actors;
  async function demand(budget = "总价600万以内", extra = {}) {
    const fields = { city: "杭州", area: "西湖边上", rooms: "三房两厅", budget, ...extra };
    const { result } = await rpc(B.owner, "business", {
      assistantId: B.assistantId,
      channel: "business",
      action: "create",
      label: "保存找房需求",
      input: { text: "杭州西湖边上三房两厅", _fingerprint: randomUUID(), fields },
    });
    return result.demand;
  }
  async function draft(price = 550) {
    const review = {
      city: "杭州",
      area: "西湖边上",
      title: "西湖边花园三房",
      rooms: "三房两厅",
      price,
      facts: "南北通透，步行可到地铁站",
    };
    const { result } = await S.call("business", {
      channel: "journey",
      action: "draftCreate",
      label: "保存房屋资料",
      input: { data: review },
    });
    return { review, draft: result.id, revision: result.revision };
  }
  async function publish(home, authorized = true) {
    const { result } = await S.call("business", {
      channel: "journey",
      action: "draftSubmit",
      label: "确认挂牌",
      input: {
        ...home,
        data: {
          identity_confirmed: true,
          rights_confirmed: true,
          share_confirmed: true,
          ...(authorized && { buyer_agent_confirmed: true }),
        },
      },
    });
    return result.listing_id;
  }
  async function assign(source, person = B, agent = C, exclusive = false) {
    if (person === S)
      await S.call("sellerMarket", {
        action: "visibility",
        listing: source,
        revision: 1,
        consentVersion: 0,
        brokerVisible: true,
      });
    const { id } = await person.mandate("grant", {
      source,
      revision: 1,
      consentVersion: person === S ? 1 : 0,
      broker: agent.actor,
      scope: "prepare",
    });
    const ref = { id, revision: 1, exclusiveVersion: 1 };
    await agent.mandate("accept", ref);
    if (exclusive) await person.mandate("confirmExclusive", ref);
    return ref;
  }
  return { db, rpc, ...actors, service, demand, draft, publish, assign };
}
