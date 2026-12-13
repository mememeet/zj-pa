// Development acceptance only. Business records, authorization and tool execution remain in CloudBase.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import { config } from "./client.mjs";
import { relayWorkerSignal } from "./worker-signal.mjs";

const c = await config(),
  streams = new Map(),
  workers = [];
const keys = new Set(
  Object.values(c.reviewAccounts)
    .filter((a) => a.uid)
    .map((a) => createHash("md5").update(a.uid).digest("hex")),
);
function authorize(token = "") {
  try {
    const [payload, signature] = token.split(".");
    const expected = createHmac("sha256", c.encryptionKey)
      .update(`review-events\n${payload}`)
      .digest("base64url");
    if (
      signature?.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    )
      return null;
    const v = JSON.parse(Buffer.from(payload, "base64url"));
    return v.expires > Date.now() && v.expires < Date.now() + 125000 && keys.has(v.key)
      ? v.key
      : null;
  } catch {
    return null;
  }
}
const broadcast = () => {
  for (const clients of streams.values()) for (const res of clients) res.write("data: {}\n\n");
};
const wake = () => {
  for (const worker of workers) worker.postMessage({ type: "wake" });
};
for (const role of ["buyer", "seller", "broker"]) {
  const worker = new Worker(new URL("./runner.mjs", import.meta.url), { workerData: { role } });
  workers.push(worker);
  worker.on("message", (m) => {
    console.log(JSON.stringify({ role: m.role, status: m.type }));
    relayWorkerSignal(m.type, { broadcast, wake });
  });
  worker.on("error", () => console.log(JSON.stringify({ role, status: "worker-error" })));
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const key = authorize(url.searchParams.get("ticket"));
  if (!key) {
    res.writeHead(401).end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/wake") {
    wake();
    broadcast();
    res.writeHead(202).end();
    return;
  }
  if (req.method !== "GET" || url.pathname !== "/events") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write("data: {}\n\n");
  if (!streams.has(key)) streams.set(key, new Set());
  streams.get(key).add(res);
  const heartbeat = setInterval(() => res.write(": alive\n\n"), 25000);
  req.on("close", () => {
    clearInterval(heartbeat);
    streams.get(key)?.delete(res);
  });
});
server.listen(19732, "127.0.0.1", () => console.log("Review bridge ready on loopback"));
wake();
