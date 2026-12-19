import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const draft = "  车位编号 １２３４５６７８ 后门见  ";
const blocked = { message: "疑似包含联系方式，消息未发送。", contactBlockId: "receipt" };

async function load(path, invoke) {
  const compiled = await build({
    entryPoints: [new URL(`../src/${path}/index.ts`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  let view;
  const calls = [];
  vm.runInNewContext(compiled.outputFiles[0].text, {
    Page: (page) => {
      view = page;
    },
    Component: (component) => {
      view = { data: component.data, ...component.methods };
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    wx: {
      getRandomValues: async () => ({ randomValues: new Uint8Array(16).buffer }),
      getStorageSync: () => "",
      cloud: {
        callFunction: async ({ data: { op, input } }) => {
          calls.push(structuredClone({ op, input }));
          return { result: await invoke(op, input) };
        },
      },
    },
  });
  view._generation = 1;
  view._alive = true;
  view.setData = (patch, done) => {
    Object.assign(view.data, patch);
    done?.();
  };
  return { view, calls };
}

for (const mode of ["direct", "group"]) {
  test(`D37 ${mode}: keeps the draft, reports only the receipt, and only posts an explicit edit`, async () => {
    const op = mode === "direct" ? "directConnect" : "brokerMatch";
    const record = { myRole: "buyer", listing: { title: "测试园" } };
    let offline = true;
    const { view, calls } = await load("pages/group", async (operation, input) => {
      if (operation === "contactFeedback") {
        if (offline) throw Error("离线");
        return { data: { submitted: true } };
      }
      if (input.text === draft.trim()) return { error: blocked };
      const key = mode === "direct" ? "connect" : "match";
      return { data: { [key]: record, messages: [{ body: input.text, senderRole: "buyer" }] } };
    });
    view.setData({ mode, assistantId: "bot", connectId: "direct", matchId: "group", text: draft });
    await view.send();
    assert.equal(calls[0].op, op);
    assert.equal(view.data.text, draft);
    assert.equal(view.data.contactBlockId, "receipt");
    view.editBlockedMessage();
    assert.equal(calls.length, 1);
    assert.equal(view.data.text, draft);
    assert.equal(view.data.contactBlockId, "");
    await view.send();
    await view.reportContactBlock();
    assert.equal(view.data.contactBlockId, "receipt");
    assert.equal(view.data.text, draft);
    offline = false;
    await view.reportContactBlock();
    assert.equal(view.data.contactBlockId, "");
    assert.equal(view.data.text, draft);
    assert.equal(calls.length, 4);
    for (const event of calls.slice(2))
      assert.deepEqual(event, {
        op: "contactFeedback",
        input: { action: "submit", assistantId: "bot", blockId: "receipt" },
      });
    view.inputText({ detail: { value: "车位旁见" } });
    await view.send();
    assert.equal(calls.length, 5);
    assert.equal(calls[4].op, op);
    assert.equal(calls[4].input.text, "车位旁见");
    assert.equal(view.data.text, "");
    assert.equal(view.data.messages[0].body, "车位旁见");
  });
}

test("D37 a pending send cannot overwrite or attribute a new draft to the old receipt", async () => {
  const { view, calls } = await load("pages/group", async () => {
    view.inputText({ detail: { value: "更新后的内容" } });
    return { error: blocked };
  });
  view.setData({ mode: "direct", text: draft });
  await view.send();
  assert.equal(view.data.text, "更新后的内容");
  assert.equal(view.data.contactBlockId, "");
  await view.reportContactBlock();
  assert.equal(calls.length, 1);
});

test("D37 shared chat form keeps values and cannot report an ordinary failure", async () => {
  const { view, calls } = await load("components/detail-sheet", async () => ({
    data: { submitted: true },
  }));
  view.properties = { assistantId: "bot" };
  view.setData({ form: {}, values: { text: draft } });
  await view.perform(
    {
      run: async () => {
        throw Error("离线");
      },
    },
    view.data.values,
    "form",
  );
  await view.reportContactBlock();
  assert.equal(calls.length, 0);
  await view.perform(
    {
      run: async () => {
        throw blocked;
      },
    },
    view.data.values,
    "form",
  );
  assert.equal(view.data.contactBlockId, "receipt");
  await view.reportContactBlock();
  assert.deepEqual(calls, [
    { op: "contactFeedback", input: { action: "submit", assistantId: "bot", blockId: "receipt" } },
  ]);
  assert.equal(view.data.contactBlockId, "");
  assert.equal(view.data.values.text, draft);
});
