import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(entry, reply, initialPage) {
  const calls = [];
  const compiled = await build({
    entryPoints: [new URL(`../src/${entry}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "neutral",
    format: "cjs",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
      __SPEECH_FUNCTION__: '""',
    },
  });
  const module = { exports: {} };
  let page = initialPage;
  const wx = {
    getRandomValues: async ({ length }) => ({
      randomValues: randomFillSync(new Uint8Array(length)).buffer,
    }),
    cloud: {
      callFunction: async ({ data }) => {
        calls.push(data);
        return { result: await reply(data) };
      },
    },
    setStorageSync() {},
    removeStorageSync() {},
    redirectTo() {},
  };
  vm.runInNewContext(compiled.outputFiles[0].text, {
    module,
    wx,
    getCurrentPages: () => [page],
    Page: (def) => {
      page = {
        ...def,
        _alive: true,
        _visible: true,
        setData(patch) {
          Object.assign(this.data, patch);
        },
      };
    },
  });
  return { calls, wx, page, call: module.exports.call };
}

test("home opens the current charter, preserves voice text on refusal and resumes the same request only once", async () => {
  let accepted = false;
  const { calls, page } = await load("pages/home/index.ts", ({ op, input }) => {
    if (op === "acceptCharter") {
      assert.equal(input.version, "v3");
      assert.equal(input.agreed, true);
      accepted = true;
      return { data: {} };
    }
    if (!accepted) return { error: { message: "请先阅读并同意《知己社区公约》。" } };
    return { data: { kind: "choice", choices: [] } };
  });
  page.data.name = "示例";
  page.voiceResult({ detail: { text: "南京两房" } });
  const first = page.submit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.data.charterMode, "confirm");
  page.closeCharter();
  await first;
  assert.equal(page.data.text, "南京两房");
  assert.deepEqual(
    calls.map((x) => x.op),
    ["overviewSend"],
  );
  const second = page.submit();
  await new Promise((resolve) => setImmediate(resolve));
  page.agreeCharter();
  await second;
  assert.deepEqual(
    calls.map((x) => x.op),
    ["overviewSend", "overviewSend", "acceptCharter", "overviewSend"],
  );
  assert.equal(calls[1].requestId, calls[3].requestId);
  assert.equal(page.data.text, "");
});

test("old session cancellation and manual verification never submit a blocked action or post proof from the client", async () => {
  let status = "unverified";
  const { calls, wx, call } = await load("lib/api.ts", ({ op }) => {
    if (op === "identityStatus") return { data: { realName: status } };
    if (op === "authorizeIdentityReview")
      return { data: { realName: "pending", authorized: true } };
    return { error: { message: "请先完成实名核验，再返回原操作确认。" } };
  });
  const args = { action: "grant", revision: 2 };
  wx.showModal = async () => ({ confirm: false });
  await assert.rejects(call("mandates", args), /未提交/);
  assert.deepEqual(
    calls.map((x) => x.op),
    ["mandates", "identityStatus"],
  );
  wx.showModal = async () => ({ confirm: true });
  await assert.rejects(call("mandates", args), /实名待核对/);
  assert.deepEqual({ ...calls.at(-1).input }, { authorized: true, version: "identity-v1" });
  status = "verified";
  await assert.rejects(call("mandates", args), /再次确认/);
  assert.equal(calls.filter((x) => x.op === "mandates").length, 3);
  assert.equal(calls.filter((x) => x.op === "authorizeIdentityReview").length, 1);
});

test("identity interception opens the in-page standard KYC sheet without replaying the blocked action", async () => {
  const hostPage = {
    data: {},
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  const { calls, wx, call } = await load(
    "lib/api.ts",
    ({ op }) => {
      if (op === "identityStatus") return { data: { realName: "unverified" } };
      return { error: { message: "请先完成实名核验，再返回原操作确认。" } };
    },
    hostPage,
  );
  wx.showModal = async (opts) => {
    assert.equal(opts.confirmText, "去实名认证");
    return { confirm: true };
  };
  await assert.rejects(call("mandates", { action: "grant", revision: 2 }), /完成实名认证/);
  assert.equal(hostPage.data.sheet, "identity");
  assert.equal(hostPage.data.sheetId, "verify");
  assert.deepEqual(
    calls.map((x) => x.op),
    ["mandates", "identityStatus"],
  );
});

test("creating a private assistant does not sign or request the charter", async () => {
  const { page, calls } = await load("pages/create/index.ts", ({ op }) => ({
    data: op === "createAssistant" ? { assistant: { id: "test" } } : {},
  }));
  await page.select({ currentTarget: { dataset: { role: "buyer" } } });
  assert.deepEqual(
    calls.map((x) => x.op),
    ["createAssistant", "bootstrap"],
  );
});
