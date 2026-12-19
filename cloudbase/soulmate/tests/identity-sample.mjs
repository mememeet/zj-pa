import { randomUUID } from "node:crypto";

// PGlite only. Prepare the same prerequisites a pre-verified test account has,
// without any exemption inside the deployed service or SQL authorization path.
export async function prepareSample(db, owner, op, arg) {
  const {
    rows: [row],
  } = await db.query("SELECT soulmate_web.identity_requirement($1,$2,$3) AS requirement", [
    owner,
    op,
    JSON.stringify(arg),
  ]);
  if (!row.requirement) return;
  const {
    rows: [{ state }],
  } = await db.query("SELECT soulmate_web.identity_state($1) AS state", [owner]);
  if (!state.charterAccepted) {
    await db.query("SELECT public.soulmate_web_call($1,'acceptCharter',$2,$3)", [
      owner,
      JSON.stringify({ version: state.charterVersion, agreed: true }),
      randomUUID(),
    ]);
  }
  if (row.requirement === "real_name" && state.realName === "unverified") {
    await db.query("SELECT soulmate_web.identity_state($1,true)", [owner]);
    await db.query(
      `SELECT soulmate_web.resolve_identity_review(namespace,id,gen_random_uuid(),'verified',now()+interval '1 day')
       FROM soulmate_web.identity_review, soulmate_web.credit_actor($1) ctx
       WHERE namespace=ctx->>'schema' AND actor::text=ctx->>'actor' AND status='pending' AND capability='real_name'`,
      [owner],
    );
  }
}
