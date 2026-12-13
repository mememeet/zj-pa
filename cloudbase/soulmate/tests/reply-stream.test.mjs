import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { replyPrefix, replyStream } = require("../functions/soulmate/reply-stream");
const { createService } = require("../functions/soulmate/service");
const { secretBox } = require("../functions/soulmate/provider");

test("only preview answer text, never fields, escape fragments or a nested envelope", async () => {
  for (const data of [
    '{"title":"title","reply":"no"}',
    '{"profile":{"name":"private"}}',
    '{"reply":"{\\"reply\\":',
    "draft",
    '{"reply":"\\uD83D',
  ])
    assert.equal(replyPrefix(data), "");
  assert.equal(replyPrefix('{"reply":"上海\\n\\u4e'), "上海\n");
  assert.equal(replyPrefix('{"reply":"上海\\"例子\\"","title":"metadata"}'), '上海"例子"');
  const messages = [];
  const sink = replyStream((text) => messages.push(text));
  sink.append('{"reply":"上海\\"采光好\\"，');
  sink.reset();
  assert.deepEqual(messages, ['上海"采光好"，', ""]);
});
test("SSE verifies identity, restricts the operation and flushes a preview before the receipt", async (t) => {
  const { streamServer } = require("../functions/soulmate/http-server");
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let visits = 0;
  const server = streamServer(
    async (owner, event, show) => {
      visits++;
      assert.equal(owner, "verified");
      assert.ok(!event.input.owner);
      assert.deepEqual(Object.keys(event.input), ["assets", "assistantId", "text"]);
      show("第一段🌿");
      await gate;
      return { ok: true };
    },
    async (auth) => (auth === "Bearer test" ? "verified" : undefined),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    release();
    server.closeAllConnections();
    server.close();
  });
  const event = {
    op: "send",
    requestId: randomUUID(),
    input: { assistantId: randomUUID(), text: "问题", assets: [], owner: "other" },
  };
  const post = (body, authorization = "Bearer test") =>
    fetch(`http://127.0.0.1:${server.address().port}`, {
      method: "POST",
      headers: { authorization },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
  assert.equal((await post(event, "")).status, 401);
  assert.equal((await post({ ...event, op: "business" })).status, 400);
  assert.equal((await post({ ...event, input: { ...event.input, assets: ["file"] } })).status, 400);
  assert.equal(visits, 0);
  const result = await post(event);
  const reader = result.body.getReader();
  let text = "";
  while (!text.includes("event: reply")) {
    const fragment = await reader.read();
    assert.ok(!fragment.done);
    text += Buffer.from(fragment.value).toString();
  }
  assert.equal(JSON.parse(text.split("data: ")[1]), "第一段🌿");
  assert.ok(!text.includes("event: done"));
  release();
  const rest = await reader.read();
  assert.match(Buffer.from(rest.value).toString(), /event: done/);
  assert.equal(visits, 1);
});
test("the same request retried over ordinary send never adds another turn", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "preview-user",
    box = secretBox(Buffer.alloc(32, 7).toString("base64"));
  await rpc(owner, "bootstrap");
  const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  await rpc(owner, "saveConnection", {
    label: "test",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  const requestId = randomUUID();
  const previews = [];
  const lib = await import("../.build/function/agent-runtime.mjs");
  const service = createService({
    box,
    rpc,
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        async *run(req) {
          if (req.tools.length === 0) {
            assert.equal(req.history.length, 0);
            yield { type: "text", text: '{"reply":"请先确认采光情况。"' };
            yield {
              type: "done",
              text: '{"reply":"请先确认采光情况。","profile":{"area":"宝山"}}',
            };
            return;
          }
          yield { type: "text", text: '{"reply":"工具前不可见的片段' };
          await req.executeTool("inspect_anjia", {}, "check");
          yield { type: "text", text: '{"rep' };
          yield { type: "text", text: 'ly":"这是给买家的回答。' };
          assert.deepEqual(previews, ["这是给买家的回答。"]);
          yield { type: "done", text: '{"reply":"这是给买家的回答。继续。"}' };
        }
      },
    }),
  });
  const event = {
    op: "send",
    requestId,
    input: { assistantId, text: "请分析一下目前的情况", assets: [] },
  };
  const receipt = await service.dispatch(owner, structuredClone(event), (text) =>
    previews.push(text),
  );
  assert.equal(receipt.messages.at(-1).body, "这是给买家的回答。继续。");
  const replay = await service.dispatch(owner, structuredClone(event));
  assert.equal(replay.messages.length, receipt.messages.length);
  assert.equal(replay.runs.length, 1);
  assert.equal(replay.messages.at(-1).id, receipt.messages.at(-1).id);
  const ask = (text) =>
    service.dispatch(
      owner,
      { op: "send", requestId: randomUUID(), input: { assistantId, text, assets: [] } },
      (t) => previews.push(t),
    );
  const answer = await ask("在宝山第一次看房怎么准备？");
  assert.equal(answer.messages.at(-1).body, "请先确认采光情况。");
  assert.equal(answer.steps.filter((s) => s.job_id === answer.runs[0].id).length, 1);
  assert.ok(!answer.business.demand);
  assert.equal(previews.at(-1), "请先确认采光情况。");
  previews.length = 0;
  await ask("帮我预约看房，另外怎么准备？");
  assert.deepEqual(previews, ["这是给买家的回答。"]);
});
