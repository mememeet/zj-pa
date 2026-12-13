const assert = require("node:assert/strict");
const { test } = require("node:test");
const { callerIdentity } = require("./identity");
test("WeChat identities are scoped by app and never accept a caller-supplied account", () => {
  const a = callerIdentity({ WX_APPID: "wx1111111111111111", WX_OPENID: "fixture-one" });
  assert.match(a, /^wechat:[0-9a-f]{64}$/);
  assert.equal(
    a,
    callerIdentity({
      TCB_UUID: "irrelevant-web-user",
      WX_APPID: "wx1111111111111111",
      WX_OPENID: "fixture-one",
    }),
  );
  assert.notEqual(a, callerIdentity({ WX_APPID: "wx2222222222222222", WX_OPENID: "fixture-one" }));
  assert.notEqual(a, callerIdentity({ WX_APPID: "wx1111111111111111", WX_OPENID: "fixture-two" }));
  assert.throws(() => callerIdentity({}), /登录/);
  assert.equal(callerIdentity({ TCB_UUID: "web-user" }), "web-user");
});
test("warm invocations use only their own context and reject a missing identity", () => {
  const sdk = require("../../.build/function/node_modules/@cloudbase/node-sdk");
  const previous = {
    WX_APPID: process.env.WX_APPID,
    WX_OPENID: process.env.WX_OPENID,
    WX_CONTEXT_KEYS: process.env.WX_CONTEXT_KEYS,
  };
  Object.assign(process.env, {
    WX_APPID: "wx1111111111111111",
    WX_OPENID: "previous-invocation",
    WX_CONTEXT_KEYS: "WX_APPID,WX_OPENID",
  });
  try {
    const current = sdk.parseContext({
      environment: JSON.stringify({ TCB_UUID: "current-web-user" }),
    });
    assert.equal(callerIdentity(current.environment), "current-web-user");
    assert.equal(
      callerIdentity(sdk.parseContext({ environ: "TCB_UUID=another-web-user" }).environ),
      "another-web-user",
    );
    assert.throws(
      () => callerIdentity(sdk.parseContext({ environment: "{}" }).environment),
      /登录/,
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
