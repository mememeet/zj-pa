import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function harness() {
  const result = await build({
    stdin: {
      contents: 'export * from "./broker-intake"; export { Details } from "./details";',
      resolveDir: new URL("../src/lib/", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_HTTP_AUTH__: "false",
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
    },
  });
  const calls = [],
    puts = [];
  const context = {
    module: { exports: {} },
    wx: {
      chooseMedia: async () => ({
        tempFiles: [{ tempFilePath: "wxfile://temp.jpg", size: 42, fileType: "image" }],
      }),
      getImageInfo: async () => ({ type: "jpeg" }),
      getFileSystemManager: () => ({ readFileSync: () => new ArrayBuffer(42) }),
      request: (opts) => {
        puts.push(opts);
        opts.success({ statusCode: 201 });
      },
      previewImage: async (opts) => {
        calls.push(opts);
      },
    },
  };
  vm.runInNewContext(result.outputFiles[0].text, context);
  const thread = {
    assistant: { id: "bot", role: "broker" },
    business: { brokerDraft: { city: "上海", area: "宝山", name: "甲" } },
  };
  const client = {
    call: async (op, arg) => {
      calls.push({ op, arg });
      if (op === "state") return thread;
      assert.equal(op, "brokerIntake");
      if (arg.action === "intent")
        return { id: `doc-${arg.slot}`, url: "https://example.invalid/upload" };
      if (arg.action === "queue")
        return [
          {
            applicationId: "test-app",
            name: "测试",
            kind: "personal",
            city: "上海",
            area: "宝山",
          },
        ];
      if (arg.action === "preview") return { url: "https://example.invalid/preview" };
      return { status: "pending" };
    },
  };
  const view = new context.module.exports.Details(
    client,
    { brokerReviewer: true },
    thread,
    () => {},
  );
  return { ...context.module.exports, view, calls, puts, wx: context.wx };
}
test("native selection is private, conditional and submits only document handles after consent", async () => {
  const { view, calls, puts, renderBrokerIntake, chooseBrokerDocument, wx } = await harness();
  let changed;
  renderBrokerIntake(view, (s) => {
    changed = s;
  });
  const [action] = view.actions.values();
  assert.ok(action.consent);
  const fields = Object.fromEntries(action.fields.map((f) => [f.key, f]));
  assert.equal(fields.area.value, "宝山");
  assert.equal(fields.kind.value, "personal");
  assert.equal(fields.license.when.value, "organization");
  assert.equal(fields.authorization.when.value, "organization");
  assert.equal(fields.verificationRef, undefined);
  const values = { name: "示例", city: "上海", area: "宝山", kind: "personal" };
  for (const key of ["idFront", "idBack", "qualification", "license", "authorization"]) {
    assert.equal(fields[key].type, "brokerDocument");
    assert.ok(fields[key].sensitive);
    values[key] = await chooseBrokerDocument();
  }
  assert.equal(calls.length, 0);
  await assert.rejects(action.run({ ...values, name: "0".repeat(18) }));
  await assert.rejects(action.run({ ...values, kind: "organization" }));
  assert.equal(calls.length, 0);
  await action.run(values);
  assert.equal(puts.length, 3);
  assert.ok(puts.every((x) => x.method === "PUT" && x.header["x-upsert"] === "false"));
  const submit = calls.find((c) => c.arg.action === "submit").arg;
  assert.equal(submit.documents.qualification, "doc-qualification");
  assert.equal(submit.documents.license, undefined);
  assert.ok(!JSON.stringify(calls).includes("wxfile"));
  assert.equal(changed, view.thread);
  wx.chooseMedia = async () => {
    throw { errMsg: "chooseMedia:fail cancel" };
  };
  assert.equal(await chooseBrokerDocument(), "");
});
test("reviewer previews are on demand and decisions require confirmation", async () => {
  const { view, calls } = await harness();
  view.thread = undefined;
  view.boot.brokerReviewer = false;
  await view.load("brokerReviews");
  assert.equal(calls.length, 0);
  assert.equal(view.actions.size, 0);
  view.boot.brokerReviewer = true;
  await view.load("brokerReviews");
  assert.equal(view.shareText(), "");
  assert.equal(calls.length, 1);
  const actions = [...view.actions.values()];
  await actions.find((a) => a.label.includes("人像")).run({});
  assert.equal(calls[1].arg.action, "preview");
  assert.ok(!JSON.stringify(view.rows).includes("example.invalid"));
  const reject = actions.find((a) => a.label.includes("退回"));
  assert.ok(reject.fields[0].required && reject.fields[0].sensitive);
  assert.ok(actions.find((a) => a.label.includes("通过")).consent);
  const call = view.client.call;
  let offline = true;
  view.client.call = async (op, arg) => {
    if (arg.action === "queue" && offline) {
      offline = false;
      throw Error("network");
    }
    return call(op, arg);
  };
  await assert.rejects(reject.run({ reason: "照片不清晰" }), /network/);
  await reject.run({ reason: "照片不清晰" });
  assert.equal(calls.filter((c) => c.arg?.action === "decide").length, 1);
  assert.equal(calls.at(-2).arg.approve, false);
  assert.equal(calls.at(-1).arg.action, "queue");
});

test("organization retry reuses successful uploads, and state refresh never resubmits", async () => {
  const { view, calls, puts, renderBrokerIntake, chooseBrokerDocument } = await harness();
  const call = view.client.call;
  let failed = false;
  view.client.call = async (op, arg) => {
    if (op === "state" && !failed) {
      failed = true;
      throw Error("network");
    }
    return call(op, arg);
  };
  view.thread.business.broker = { status: "returned", city: "上海", name: "示例" };
  view.thread.business.brokerDraft.kind = "organization";
  renderBrokerIntake(view, () => {});
  const [action] = view.actions.values();
  assert.equal(action.submitLabel, "重新提交审核");
  const values = {
    kind: "organization",
    organization: "测试机构",
    name: "示例",
    city: "上海",
    area: "静安",
  };
  for (const key of ["idFront", "idBack", "qualification", "license", "authorization"])
    values[key] = await chooseBrokerDocument();
  await assert.rejects(action.run(values), /network/);
  await action.run(values);
  assert.equal(puts.length, 5);
  assert.equal(calls.filter((x) => x.arg.action === "submit").length, 1);
  assert.equal(calls.find((x) => x.arg.action === "submit").arg.documents.license, "doc-license");
  for (const status of ["pending", "suspended", "approved"]) {
    view.actions.clear();
    view.thread.business.broker.status = status;
    renderBrokerIntake(view, () => {});
    assert.equal(view.actions.size, 0);
  }
});
