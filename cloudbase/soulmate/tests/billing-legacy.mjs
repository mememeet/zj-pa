import { randomUUID } from "node:crypto";

// Reproduce an order already in flight at upgrade time. Public payOrder must
// stay closed even when the previous client calls the old RPC directly.
export async function historicalOrder(db, rpc, kind, targetId, party, env) {
  const direct = kind === "directConnect";
  const table = direct ? "direct_payment" : "match_payment";
  const field = direct ? "connect_id" : "match_id";
  const orderId = randomUUID();
  const provider = env.ANJIA_WXPAY_LOCAL_SANDBOX === "true" ? "local_sandbox" : "wechat_jsapi";
  await db.query(
    `INSERT INTO soulmate_web.${table}
      (id,${field},room,side,owner_id,assistant_id,amount_cents,provider,merchant_id,app_id)
     SELECT $1,$2,room,role,owner_id,bot,990,$3,$4,$5 FROM soulmate_web.mandate_party
      WHERE bot=$6 AND owner_id=$7`,
    [
      orderId,
      targetId,
      provider,
      env.ANJIA_WXPAY_MCH_ID || "local-sandbox",
      env.ANJIA_WXPAY_APP_ID || "local-sandbox",
      party.bot,
      party.owner,
    ],
  );
  const order = await rpc(party.owner, kind, { action: "orderLookup", orderId });
  return { ...order, orderId };
}
