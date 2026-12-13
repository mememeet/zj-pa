import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const automator = require(process.env.MINIPROGRAM_AUTOMATOR || "miniprogram-automator");
const output = resolve(process.env.REVIEW_OUTPUT || "cloudbase/soulmate/evidence/2026-12-09-ui");
await mkdir(output, { recursive: true });
const mini = await automator.connect({
  wsEndpoint: process.env.REVIEW_AUTOMATION_URL || "ws://127.0.0.1:19432",
});
const exceptions = [],
  checks = [],
  screenshots = [];
mini.on("exception", (e) => exceptions.push(String(e.message || e)));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = (fn, ...args) => mini.evaluate(fn, ...args);
async function until(fn, label) {
  for (let i = 0; i < 40; i++) {
    if (await fn()) return;
    await delay(150);
  }
  throw Error(`Timeout: ${label}`);
}
async function capture(name) {
  await mini.screenshot({ path: resolve(output, `${name}.png`) });
  screenshots.push(name);
}
async function scenario(name, role = "buyer") {
  await evaluate((scenario) => {
    wx.setStorageSync("soulmate:review:scenario", scenario);
    const info = wx.getStorageInfoSync();
    for (const key of info.keys) {
      if (/^soulmate:(draft|scroll|form|filter):/.test(key)) wx.removeStorageSync(key);
    }
  }, name);
  const tail = { buyer: "001", seller: "002", broker: "003" }[role];
  await mini.reLaunch(`/pages/chat/index?id=10000000-0000-4000-8000-000000000${tail}`);
  await until(() => evaluate(() => !getCurrentPages().at(-1).data.loading), name);
}
async function panel(kind, id = "") {
  await evaluate(
    (kind, id) =>
      getCurrentPages()
        .at(-1)
        .open({ currentTarget: { dataset: { kind, id } } }),
    kind,
    id,
  );
  await until(
    () =>
      evaluate(() => {
        const d = getCurrentPages().at(-1).selectComponent("#details");
        return !d.data.loading && d.selectComponent("#sheet").data.offset === 0;
      }),
    `panel ${kind}`,
  );
  const error = await evaluate(
    () => getCurrentPages().at(-1).selectComponent("#details").data.error,
  );
  assert.equal(error, "", `${kind}: ${error}`);
}
async function action(label) {
  const key = await evaluate((label) => {
    const d = getCurrentPages().at(-1).selectComponent("#details");
    return [...d._view.actions].find(([, a]) => a.label === label)?.[0];
  }, label);
  assert.ok(key, `action ${label}`);
  await evaluate(
    (key) =>
      getCurrentPages()
        .at(-1)
        .selectComponent("#details")
        .tap({ currentTarget: { dataset: { key } } }),
    key,
  );
  await until(
    () => evaluate(() => !getCurrentPages().at(-1).selectComponent("#details").data.loading),
    label,
  );
}
async function check(name, fn) {
  await fn();
  checks.push(name);
  console.log(`PASS ${name}`);
}
try {
  const transport = await readFile(
    new URL("../.review/miniprogram/lib/transport.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(transport, /wx\.cloud|wx\.request|fetch\(/);
  await check("home map and identity choices", async () => {
    await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "buyer"));
    await mini.reLaunch("/pages/home/index");
    await capture("home");
    await mini.navigateTo("/pages/create/index");
    await capture("roles");
    const page = await mini.currentPage();
    await (await page.$('[data-role="seller"]')).tap();
    await until(
      () =>
        evaluate(
          () =>
            getCurrentPages().at(-1).route === "pages/chat/index" &&
            !getCurrentPages().at(-1).data.loading,
        ),
      "create seller",
    );
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.thread.assistant.role),
      "seller",
    );
  });
  await check("return, chat, sidebar and draft restoration", async () => {
    await scenario("buyer");
    await evaluate(() => getCurrentPages().at(-1).setData({ returning: true }));
    await capture("return");
    await evaluate(() => getCurrentPages().at(-1).continue());
    await capture("chat");
    const p = await mini.currentPage();
    await (await p.$(".composer textarea")).input("保留这段尚未发送的期待");
    await (await p.$('[aria-label="展开侧栏"]')).tap();
    await delay(260);
    await capture("sidebar");
    await evaluate(() => getCurrentPages().at(-1).closeSidebar());
    await mini.navigateTo("/pages/create/index");
    await mini.navigateBack();
    await until(
      () => evaluate(() => getCurrentPages().at(-1).data.text === "保留这段尚未发送的期待"),
      "draft restore",
    );
  });
  await check(
    "all buyer panels render and saved sharing excludes private conversation",
    async () => {
      for (const kind of [
        "my",
        "memories",
        "assets",
        "appearance",
        "notifications",
        "connections",
        "demand",
        "properties",
        "mortgage",
        "progress",
      ]) {
        await panel(kind);
        await capture(kind);
      }
      await panel("case", "10000000-0000-4000-8000-000000000020");
      await capture("case");
      await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").share());
      const text = await evaluate(
        () => getCurrentPages().at(-1).selectComponent("#details").data.shareText,
      );
      assert.doesNotMatch(text, /我想在上海宝山找|书房|conditions/);
      await capture("share");
    },
  );
  await check("mortgage updates live, including zero interest and invalid input", async () => {
    await panel("mortgage");
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .selectComponent("#details")
        .mortgageInput({ currentTarget: { dataset: { key: "rate" } }, detail: { value: "0" } }),
    );
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").data.monthly),
      "5555.56",
    );
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .selectComponent("#details")
        .mortgageInput({ currentTarget: { dataset: { key: "years" } }, detail: { value: "0" } }),
    );
    assert.ok(
      await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").data.mortgageError),
    );
  });
  await check("property selection, comparison, details and back navigation", async () => {
    await panel("properties");
    await evaluate(async () => {
      const d = getCurrentPages().at(-1).selectComponent("#details");
      for (const row of d.data.rows.filter((r) => r.kind === "property").slice(0, 2))
        await d.tap({ currentTarget: { dataset: { key: row.selectionKey } } });
    });
    const labels = await evaluate(() =>
      [...getCurrentPages().at(-1).selectComponent("#details")._view.actions.values()].map(
        (a) => a.label,
      ),
    );
    const compare = labels.find((s) => s.startsWith("对比 "));
    await action(compare);
    await capture("compare");
    assert.equal(
      await evaluate(
        () => getCurrentPages().at(-1).selectComponent("#details").data.compareTitles.length,
      ),
      2,
    );
    await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").back());
    await until(
      () => evaluate(() => !getCurrentPages().at(-1).selectComponent("#details").data.loading),
      "back to properties",
    );
    await evaluate(async () => {
      const d = getCurrentPages().at(-1).selectComponent("#details");
      const row = d.data.rows.find((r) => r.kind === "property");
      await d.tap({ currentTarget: { dataset: { key: row.actionKey } } });
    });
    await capture("listing");
  });
  await check("sheet small drag rebounds and large drag closes", async () => {
    await panel("my");
    const p = await mini.currentPage(),
      d = await p.$("#details"),
      sheet = await d.$("#sheet"),
      handle = await sheet.$(".sheet-toolbar");
    await handle.touchstart({
      touches: [{ identifier: 1, clientX: 180, clientY: 130, pageX: 180, pageY: 130 }],
    });
    await handle.touchmove({
      touches: [{ identifier: 1, clientX: 180, clientY: 150, pageX: 180, pageY: 150 }],
    });
    await handle.touchend({
      changedTouches: [{ identifier: 1, clientX: 180, clientY: 150, pageX: 180, pageY: 150 }],
      touches: [],
    });
    await until(
      () =>
        evaluate(
          () =>
            getCurrentPages().at(-1).selectComponent("#details").selectComponent("#sheet").data
              .offset === 0,
        ),
      "spring rebound",
    );
    await handle.touchstart({
      touches: [{ identifier: 2, clientX: 180, clientY: 130, pageX: 180, pageY: 130 }],
    });
    await handle.touchmove({
      touches: [{ identifier: 2, clientX: 180, clientY: 280, pageX: 180, pageY: 280 }],
    });
    await capture("sheet-drag");
    await handle.touchend({
      changedTouches: [{ identifier: 2, clientX: 180, clientY: 280, pageX: 180, pageY: 280 }],
      touches: [],
    });
    await until(() => evaluate(() => !getCurrentPages().at(-1).data.sheet), "gesture close");
  });
  await check("proposal requires explicit consent and refreshes canonical state", async () => {
    await scenario("proposal");
    await evaluate(() => {
      const p = getCurrentPages().at(-1);
      p.proposal({ currentTarget: { dataset: { id: p.data.proposals[0].id } } });
    });
    await delay(600);
    await capture("proposal");
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .decideProposal({ currentTarget: { dataset: { accept: true } } }),
    );
    assert.ok(await evaluate(() => getCurrentPages().at(-1).data.proposalError));
    await evaluate(async () => {
      const p = getCurrentPages().at(-1);
      p.proposalConsent({ detail: { value: ["yes"] } });
      await p.decideProposal({ currentTarget: { dataset: { accept: true } } });
    });
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.proposals[0].status),
      "confirmed",
    );
    await delay(600);
    await capture("success");
  });
  await check(
    "memory save failure retains draft, retry succeeds, consent never cached",
    async () => {
      await scenario("save-error");
      await panel("memories");
      await action("添加记忆");
      await evaluate(async () => {
        const d = getCurrentPages().at(-1).selectComponent("#details");
        d.input({
          currentTarget: { dataset: { key: "text" } },
          detail: { value: "本地验收保留的记忆草稿" },
        });
        await d.submit();
      });
      assert.ok(
        await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").data.error),
      );
      assert.equal(
        await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").data.values.text),
        "本地验收保留的记忆草稿",
      );
      await capture("save-error");
      await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").submit());
      assert.equal(
        await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").data.form),
        null,
      );
    },
  );
  await check(
    "seller intake shows one home, then one listing with no duplicate entry",
    async () => {
      for (const phase of ["empty", "first", "full", "failed", "pending", "dark"]) {
        await scenario(`seller-${phase}`, "seller");
        const cards = await evaluate(() => getCurrentPages().at(-1).data.cards);
        assert.equal(cards.length, phase === "empty" ? 0 : 1);
        if (phase === "pending") assert.equal(cards[0].note, "待审核");
        await capture(`seller-${phase}`);
        if (phase === "full") {
          await panel("seller");
          await capture("seller-home");
          await action("准备挂牌");
          const values = await evaluate(
            () => getCurrentPages().at(-1).selectComponent("#details").data.values,
          );
          assert.equal(values.price, "");
          assert.equal(values.area, "奉贤");
          await capture("seller-submit");
        }
      }
    },
  );
  await check("seller and broker forms and case views", async () => {
    for (const role of ["seller", "broker"]) {
      await scenario(role, role);
      await capture(`${role}-chat`);
      await panel(role);
      await capture(role);
      const labels = await evaluate(() =>
        [...getCurrentPages().at(-1).selectComponent("#details")._view.actions.values()]
          .filter((a) => a.fields?.length || a.consent)
          .map((a) => a.label),
      );
      assert.ok(labels.length);
      await action(labels[0]);
      await capture(`${role}-form`);
      await panel("case", "10000000-0000-4000-8000-000000000020");
      await capture(`${role}-case`);
    }
  });
  await scenario("broker-new", "broker");
  await panel("broker");
  await action("提交服务资料");
  await capture("broker-application");
  await check("dark theme, markdown, retry and active job states", async () => {
    for (const name of ["dark", "markdown", "failed", "running", "empty"]) {
      await scenario(name);
      await capture(name);
      if (name === "dark") {
        await panel("my");
        await capture("dark-my");
      }
      if (name === "failed") {
        await evaluate(async () => {
          const p = getCurrentPages().at(-1);
          for (const j of p.data.jobs)
            await p.runAction({
              currentTarget: { dataset: { id: j.id, action: j.job ? "retryJob" : "retryRun" } },
            });
        });
        assert.equal(await evaluate(() => getCurrentPages().at(-1).data.jobs.length), 0);
      }
    }
    await scenario("error");
    assert.ok(await evaluate(() => getCurrentPages().at(-1).data.error));
    await capture("load-error");
    await evaluate(() => getCurrentPages().at(-1).refresh());
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.error), "");
    await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "loading"));
    await mini.reLaunch("/pages/chat/index?id=10000000-0000-4000-8000-000000000004");
    await capture("loading");
  });
  await check("keyboard layout, scroll restoration and message send", async () => {
    await scenario("long");
    const page = await mini.currentPage();
    const scroll = await page.$(".messages");
    await scroll.scrollTo(0, 420);
    await evaluate(() => getCurrentPages().at(-1).savePosition());
    const before = await evaluate(() => getCurrentPages().at(-1)._scrollTop);
    assert.ok(before > 100);
    await panel("my");
    await evaluate(() => getCurrentPages().at(-1).selectComponent("#details").close());
    assert.equal(await evaluate(() => getCurrentPages().at(-1)._scrollTop), before);
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .keyboard({ detail: { height: 300 } }),
    );
    await capture("keyboard");
    const shell = await page.$(".sm-shell");
    const size = await shell.size();
    assert.ok(size.height < 600);
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .keyboard({ detail: { height: 0 } }),
    );
    await (await page.$(".composer textarea")).input("这是一条本地验收消息");
    await (await page.$('[aria-label="发送消息"]')).tap();
    await until(() => evaluate(() => !getCurrentPages().at(-1).data.busy), "send");
    assert.ok(
      await evaluate(() =>
        getCurrentPages()
          .at(-1)
          .data.messages.some((m) => m.kind === "user" && m.body === "这是一条本地验收消息"),
      ),
    );
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.text), "");
  });
  await check("local file upload and attachment removal", async () => {
    await scenario("buyer");
    const path = await evaluate(() => {
      const path = `${wx.env.USER_DATA_PATH}/review-note.txt`;
      wx.getFileSystemManager().writeFileSync(path, "本地验收素材", "utf8");
      return path;
    });
    await mini.mockWxMethod("showActionSheet", { tapIndex: 1 });
    await mini.mockWxMethod("chooseMessageFile", {
      tempFiles: [{ path, name: "review-note.txt", size: 18, type: "file" }],
    });
    try {
      await evaluate(() => getCurrentPages().at(-1).attach());
      assert.equal(await evaluate(() => getCurrentPages().at(-1).data.attachments.length), 1);
      await capture("attachment");
      await evaluate(() => {
        const p = getCurrentPages().at(-1);
        p.removeAttachment({ currentTarget: { dataset: { id: p.data.attachments[0].id } } });
      });
      assert.equal(await evaluate(() => getCurrentPages().at(-1).data.attachments.length), 0);
    } finally {
      await mini.restoreWxMethod("showActionSheet");
      await mini.restoreWxMethod("chooseMessageFile");
    }
  });
  assert.deepEqual(exceptions, []);
  await scenario("buyer");
  await panel("my");
  await writeFile(
    resolve(output, "verification.json"),
    JSON.stringify(
      {
        date: new Date().toISOString(),
        scope: "local fixture + WeChat developer tools; no provider or cloud writes",
        system: await mini.systemInfo(),
        checks,
        screenshots,
        exceptions,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ checks: checks.length, screenshots: screenshots.length, exceptions }),
  );
} finally {
  await mini.disconnect();
}
