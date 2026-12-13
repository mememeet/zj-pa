const { createServer } = require("node:http");
const { PublicError } = require("./business");

// Never derive identity from the body or from a client-supplied user id.
async function identify(authorization) {
  const env = process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  if (!env || !/^Bearer \S+$/i.test(authorization || "")) return;
  const result = await fetch(`https://${env}.api.tcloudbasegateway.com/auth/v1/user/me`, {
    headers: { authorization },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) return;
  const { sub } = await result.json();
  if (typeof sub === "string" && sub.length && sub.length < 300) return sub;
}

async function readSend(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 40000) return;
    parts.push(chunk);
  }
  const event = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (
    event?.op !== "send" ||
    !event.requestId ||
    typeof event.input?.text !== "string" ||
    !event.input.text.trim() ||
    !Array.isArray(event.input.assets) ||
    event.input.assets.length
  )
    return;
  const { assistantId, text } = event.input;
  if (typeof assistantId !== "string" || typeof event.requestId !== "string") return;
  // The event gateway serializes input keys alphabetically before the service hashes the request.
  return { op: "send", input: { assets: [], assistantId, text }, requestId: event.requestId };
}

// ASCII frames tolerate arbitrary byte boundaries on mini program runtimes without TextDecoder.
function frame(kind, value) {
  const json = JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `event: ${kind}\ndata: ${json}\n\n`;
}
function streamServer(dispatch, authenticate = identify) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-transform");
    const reject = (status) => {
      res.writeHead(status);
      res.end();
    };
    if (req.method !== "POST") return reject(405);
    const event = await readSend(req).catch(() => null);
    if (!event) return reject(400);
    let owner;
    try {
      owner = await authenticate(req.headers.authorization);
    } catch {
      return reject(503);
    }
    if (!owner) return reject(401);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    const heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableNeedDrain) res.write(": keepalive\n\n");
    }, 12000);
    heartbeat.unref();
    try {
      const data = await dispatch(owner, event, (text) => {
        if (!res.destroyed && !res.writableNeedDrain) res.write(frame("reply", text));
      });
      if (!res.destroyed) res.end(frame("done", { data }));
    } catch (error) {
      if (!res.destroyed)
        res.end(
          frame("done", {
            error: {
              message:
                error instanceof PublicError ? error.message : "暂时无法完成操作，请稍后重试。",
            },
          }),
        );
    } finally {
      clearInterval(heartbeat);
    }
  });
}
if (require.main === module) streamServer(require("./index").sendStream).listen(9000);
module.exports = { streamServer, frame };
