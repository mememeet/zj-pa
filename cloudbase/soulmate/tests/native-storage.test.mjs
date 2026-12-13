import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./fixture.mjs";

test("native signed assets retain owner, assistant, path, size and MIME fences without weakening storage RLS", async () => {
  const { db, rpc } = await database();
  try {
    const owner = `wechat:${"a".repeat(64)}`;
    const other = `wechat:${"b".repeat(64)}`;
    const a = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const b = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const c = (await rpc(other, "createAssistant", { role: "buyer" })).assistant.id;
    const intent = await rpc(owner, "assetIntent", {
      assistantId: a,
      name: "fixture.txt",
      mime: "text/plain",
      size: 5,
    });
    const input = { assistantId: a, id: intent.id, fileId: intent.cloud_path };
    const path = intent.cloud_path.slice(intent.cloud_path.indexOf("/") + 1);
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('soulmate-web-assets',$1,$2)",
      [path, JSON.stringify({ size: 4, mimetype: "text/plain" })],
    );
    await assert.rejects(rpc(owner, "assetCommit", input), /上传尚未完成/);
    await db.query("UPDATE storage.objects SET metadata=$1 WHERE name=$2", [
      JSON.stringify({ size: 5, mimetype: "application/pdf" }),
      path,
    ]);
    await assert.rejects(rpc(owner, "assetCommit", input), /上传尚未完成/);
    await db.query("UPDATE storage.objects SET metadata=$1 WHERE name=$2", [
      JSON.stringify({ size: 5, mimetype: "text/plain" }),
      path,
    ]);
    await assert.rejects(rpc(owner, "assetCommit", { ...input, assistantId: b }), /素材/);
    await assert.rejects(rpc(other, "assetCommit", { ...input, assistantId: c }), /素材/);
    await assert.rejects(
      rpc(owner, "assetCommit", { ...input, fileId: `${intent.cloud_path}-other` }),
      /素材/,
    );
    assert.equal((await rpc(owner, "assetCommit", input)).file_id, intent.cloud_path);
    await db.exec("SET ROLE anon");
    assert.equal((await db.query("SELECT * FROM storage.objects")).rows.length, 0);
    await db.exec("RESET ROLE");
    const web = (await rpc("web-owner", "createAssistant", { role: "buyer" })).assistant.id;
    const webIntent = await rpc("web-owner", "assetIntent", {
      assistantId: web,
      name: "fixture.txt",
      mime: "text/plain",
      size: 5,
    });
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('soulmate-web-assets',$1,$2)",
      [
        webIntent.cloud_path.slice(webIntent.cloud_path.indexOf("/") + 1),
        JSON.stringify({ size: 5, mimetype: "text/plain" }),
      ],
    );
    await assert.rejects(
      rpc("web-owner", "assetCommit", {
        assistantId: web,
        id: webIntent.id,
        fileId: webIntent.cloud_path,
      }),
      /上传尚未完成/,
    );
  } finally {
    await db.close();
  }
});
