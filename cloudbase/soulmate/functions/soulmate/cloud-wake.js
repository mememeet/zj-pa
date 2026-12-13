const crypto = require("node:crypto");
function createWake({ key, rpc, invoke }) {
  const mac = (purpose, value) =>
    crypto.createHmac("sha256", key).update(`${purpose}\n${value}`).digest("base64url");
  const equal = (a, b) =>
    typeof a === "string" &&
    a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const timer = () => mac("recovery", "soulmate");
  const ticket = (owner) => {
    const payload = Buffer.from(
      JSON.stringify({
        key: crypto.createHash("md5").update(owner).digest("hex"),
        expires: Date.now() + 120000,
      }),
    ).toString("base64url");
    return `${payload}.${mac("review-events", payload)}`;
  };
  async function owner(owner) {
    const payload = JSON.stringify({
      owner,
      expires: Date.now() + 60000,
      nonce: crypto.randomUUID(),
    });
    await invoke({ soulmateWake: payload, signature: mac("wake", payload) });
  }
  async function pending() {
    const owners = await rpc("internal-worker", "cloudReadyOwners", {});
    await Promise.all(owners.slice(0, 8).map(owner));
  }
  function internal(event) {
    if (event.Type === "Timer" && equal(event.TriggerName, `sm-recovery-${timer()}`))
      return { recovery: true };
    if (
      typeof event.soulmateWake !== "string" ||
      !equal(event.signature, mac("wake", event.soulmateWake))
    )
      return null;
    try {
      const value = JSON.parse(event.soulmateWake);
      if (
        typeof value.owner === "string" &&
        value.expires > Date.now() &&
        value.expires < Date.now() + 65000
      )
        return value;
    } catch {}
    return null;
  }
  return { owner, pending, internal, timer, ticket };
}
function scfInvoker() {
  const { scf } = require("tencentcloud-sdk-nodejs-scf");
  const client = new scf.v20180416.Client({
    credential: {
      secretId: process.env.TENCENTCLOUD_SECRETID,
      secretKey: process.env.TENCENTCLOUD_SECRETKEY,
      token: process.env.TENCENTCLOUD_SESSIONTOKEN,
    },
    region: process.env.TENCENTCLOUD_REGION || "ap-shanghai",
    profile: { httpProfile: { reqTimeout: 10 } },
  });
  return async (event) => {
    await client.Invoke({
      FunctionName:
        process.env.SCF_FUNCTIONNAME === "soulmate-chat-stream"
          ? "soulmate-agent-runtime"
          : process.env.SCF_FUNCTIONNAME || "soulmate-agent-runtime",
      Namespace: process.env.SCF_NAMESPACE || process.env.TCB_ENV,
      InvocationType: "Event",
      ClientContext: JSON.stringify(event),
    });
  };
}
module.exports = { createWake, scfInvoker };
