import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecognizer } from "../functions/speech/recognize.js";

const settings = {
  NLS_APP_KEY: "example",
  NLS_ACCESS_KEY_ID: "fake-id",
  NLS_ACCESS_KEY_SECRET: "secret-placeholder",
};
const audio = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(190)]).toString("base64");
const ok = (json) => ({ ok: true, json: async () => json });
const token = () => ok({ Token: { Id: "mock", ExpireTime: Date.now() / 1000 + 900 } });
test("anonymous, oversized, unconfigured and non-MP3 requests never reach NLS", async () => {
  let count = 0;
  const send = async () => {
    count++;
    throw Error("unexpected");
  };
  const run = createRecognizer(settings, send);
  for (const [owner, input] of [
    ["", { audio }],
    ["id", { audio: "A".repeat(350004) }],
    ["id", { audio: "A".repeat(204) }],
    ["id", null],
  ])
    assert.ok((await run(owner, input)).error);
  assert.ok((await createRecognizer({}, send)("id", { audio })).error);
  assert.equal(count, 0);
});
test("token remains on server, audio is binary, final transcript returned without provider metadata", async () => {
  let issued = 0,
    called = 0;
  const run = createRecognizer(settings, async (url, options) => {
    const target = new URL(url);
    if (target.hostname.startsWith("nls-meta")) {
      issued++;
      assert.equal(target.searchParams.get("Action"), "CreateToken");
      assert.ok(target.searchParams.get("Signature"));
      assert.ok(!url.includes(settings.NLS_ACCESS_KEY_SECRET));
      return token();
    }
    assert.equal(target.searchParams.get("sample_rate"), "16000");
    assert.equal(target.searchParams.get("format"), "mp3");
    assert.equal(options.headers["X-NLS-Token"], "mock");
    assert.equal(options.body.toString("base64"), audio);
    called++;
    return ok({ status: 20000000, result: " 杭州滨江 ", secret: "hidden" });
  });
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await run("user", { audio }), { data: { text: "杭州滨江" } });
  assert.equal(issued, 1);
  assert.equal(called, 2);
});
test("two concurrent callers share token refresh and duplicate user calls are refused", async () => {
  let issued = 0;
  const run = createRecognizer(settings, async (url) => {
    if (typeof url === "string") {
      issued++;
      return token();
    }
    throw Error("sensitive upstream failure");
  });
  const first = run("u1", { audio }),
    second = run("u2", { audio });
  assert.match((await run("u1", { audio })).error.message, /繁忙/);
  assert.match((await run("u3", { audio })).error.message, /繁忙/);
  for (const r of await Promise.all([first, second]))
    assert.doesNotMatch(r.error.message, /sensitive/);
  assert.equal(issued, 1);
});
