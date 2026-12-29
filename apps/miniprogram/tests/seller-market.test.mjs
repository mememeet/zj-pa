import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../src/lib/seller-home.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  format: "cjs",
  platform: "neutral",
});
const scope = { module: { exports: {} } };
vm.runInNewContext(result.outputFiles[0].text, scope);
const { renderSeller, sellerPreview, sellerCard } = scope.module.exports;
const listing = {
  id: "one",
  revision: 1,
  title: "测试房屋",
  city: "上海",
  area: "宝山",
  rooms: "三房",
  price_wan: 470,
  facts: "朝南",
  status: "published",
  consentVersion: 0,
  brokerVisible: false,
};
const home = {
  id: "draft",
  revision: 2,
  body: {
    intake: true,
    title: "测试房屋",
    city: "上海",
    area: "宝山",
    rooms: "三房",
    askingWan: 470,
    netWan: 410,
    features: "朝南",
    plan: "PRIVATE",
    photoAssetIds: ["photo"],
    documentAssetIds: ["doc"],
  },
};
function panel(list = [], drafts = []) {
  const calls = [];
  const thread = {
    assistant: { id: "seller", role: "seller" },
    business: { list },
    journeys: { drafts },
    assets: [
      { id: "photo", name: "客厅.jpg", file_id: "path", mime: "image/jpeg" },
      { id: "doc", name: "PRIVATE.pdf", mime: "application/pdf" },
    ],
  };
  const actions = new Map();
  const view = {
    thread,
    actions,
    rows: [],
    kind: "seller",
    client: {
      call: async (op, arg) => {
        calls.push({ op, arg });
        if (arg.action === "compare")
          return { list: [{ ...listing, brokerPosted: true }], catalog: [] };
        if (op === "state") return thread;
        return { brokerVisible: arg.brokerVisible, consentVersion: 1 };
      },
    },
    business: async (channel, action, input) => {
      calls.push({ channel, action, input });
    },
    text(label) {
      this.row("text", label);
    },
    heading(label) {
      this.row("heading", label);
    },
    row(kind, label, value) {
      this.rows.push({ kind, label, value });
    },
    command(label, run, fields = [], consent) {
      const key = `a${actions.size}`;
      actions.set(key, { label, run, fields, consent });
      return key;
    },
    action(...args) {
      return this.command(...args);
    },
    button(...args) {
      return this.command(...args);
    },
  };
  view.editIntake = () => calls.push({ op: "editIntake" });
  view.sellerCompare = () => calls.push({ op: "sellerCompare" });
  function render() {
    actions.clear();
    view.rows = [];
    renderSeller(view, thread);
  }
  render();
  return {
    thread,
    view,
    calls,
    render,
    find: (pattern) => [...actions.values()].find((a) => pattern.test(a.label)),
  };
}
test("live preview uses edited public fields, defaults house photos public, and hides credentials", async () => {
  const { find, calls } = panel([], [home]);
  const form = find(/准备挂牌/);
  const values = Object.fromEntries(form.fields.map((f) => [f.key, f.value]));
  values.evidence_ref = "PRIVATE";
  values.price = "485";
  const preview = sellerPreview(form, values);
  assert.match(preview, /485/);
  assert.match(preview, /匹配买家的受托经纪人可看挂牌摘要，其他经纪人默认不可见/);
  assert.match(preview, /客厅/);
  assert.doesNotMatch(preview, /PRIVATE|410|470|产证/);
  assert.equal(sellerPreview({ label: "其他" }, values), "");
  assert.equal(
    form.fields.some((f) => f.key.startsWith("photo-") || f.key.startsWith("video-")),
    false,
  );
  await form.run(values);
  assert.equal(calls[0].action, "draftSubmit");
  assert.deepEqual([...calls[0].input.approvedPhotos], ["photo"]);
  assert.doesNotMatch(JSON.stringify(calls[0].input.review), /photo|doc|410/);
});
test("owner visibility uses separate version, seller sheet exposes compare and edit actions, delisted cards are stale", async () => {
  const { find, calls, render, view } = panel([{ ...listing }]);
  assert.equal(calls.length, 0);
  const grant = find(/开放|允许|授权/);
  assert.ok(grant.consent);
  await grant.run({});
  assert.equal(calls[0].op, "sellerMarket");
  assert.equal(calls[0].arg.brokerVisible, true);
  assert.equal(calls[0].arg.consentVersion, 0);
  assert.ok(view.rows.some((r) => r.key === "listing-one"));
  assert.equal(calls[1].op, "mandates");
  assert.equal(calls[1].arg.action, "list");
  render();
  await find(/撤回经纪人/).run({});
  assert.equal(calls.at(-2).arg.brokerVisible, false);
  assert.equal(calls.at(-2).arg.consentVersion, 1);
  assert.equal(calls.at(-1).op, "mandates");
  await find(/查同城参考/).run({});
  assert.equal(calls.at(-1).op, "sellerCompare");
  const draftPanel = panel([], [home]);
  await draftPanel.find(/编辑房屋信息/).run({});
  assert.equal(draftPanel.calls.at(-1).op, "editIntake");
  await draftPanel.find(/查同城参考/).run({});
  assert.equal(draftPanel.calls.at(-1).op, "sellerCompare");
  const stale = panel([{ ...listing, status: "withdrawn" }]);
  assert.match(sellerCard(stale.thread).note, /已下架/);
  assert.equal(stale.find(/授权|开放|下架|撤回|查同城参考/), undefined);
});
test("rejection explains the correction and only offers it when permitted", async () => {
  const rejected = { ...listing, status: "rejected", review_note: "请补充面积", canCorrect: true };
  const { view, find, calls } = panel([rejected]);
  assert.match(JSON.stringify(view.rows), /请补充面积/);
  await find(/补正/).run({});
  assert.equal(calls[0].arg.action, "correct");
  assert.equal(panel([{ ...rejected, canCorrect: false }]).find(/补正/), undefined);
});

test("buyer requests only approved positions using current revision and opens signed images", async () => {
  const { view, find } = panel();
  let opened;
  scope.wx = {
    previewImage: async (image) => {
      opened = image;
    },
  };
  view.thread.assistant = { id: "buyer", role: "buyer" };
  view.published = { ...listing, photoCount: 2 };
  const calls = [];
  view.client.call = async (op, input) => {
    calls.push({ op, ...input });
    return { url: `https://example.com/${input.index}` };
  };
  scope.module.exports.renderListingPhotos(view, view.published);
  const open = find(/查看房屋照片/);
  await open.run({});
  assert.deepEqual(
    calls.map((c) => c.index),
    [0, 1],
  );
  assert.ok(
    calls.every(
      (c) =>
        c.listing === listing.id &&
        c.revision === 1 &&
        c.assistantId === "buyer" &&
        c.action === "photo",
    ),
  );
  assert.equal(opened.urls.length, 2);
  opened = undefined;
  view.client.call = async () => ({ path: "private" });
  await assert.rejects(open.run({}));
  assert.equal(opened, undefined);
});
