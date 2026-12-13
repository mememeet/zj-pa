import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import { inspectLocalCodex } from "../.build/codex-local-runtime.mjs";

export function allowedLocalRequest(req, origin) {
  return (
    [new URL(origin).host, "127.0.0.1:19732"].includes(req.headers.host) &&
    (!req.headers.origin || req.headers.origin === origin) &&
    !["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])
  );
}
export function sessionActive(session) {
  return !!session && session.expires > Date.now() && session.current.alive;
}
export async function startBridge({
  origin = "http://127.0.0.1:19728",
  model,
  port = 19732,
  createWorker = (data) =>
    new Worker(new URL("./runner.mjs", import.meta.url), { workerData: data }),
} = {}) {
  model ||= (await inspectLocalCodex()).model;
  const sessions = new Map(),
    accounts = new Map();
  const cookieName = "soulmate_local_runtime";
  const token = (req) =>
    (req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
  const broadcast = (account) => {
    for (const res of account.streams) res.write("data: {}\n\n");
  };
  const dropSession = (value) => {
    const current = sessions.get(value)?.current;
    sessions.delete(value);
    if (current && ![...sessions.values()].some((s) => sessionActive(s) && s.current === current)) {
      current.worker.postMessage({ type: "stop" });
      for (const stream of current.streams) stream.end();
      for (const [key, account] of accounts) if (account === current) accounts.delete(key);
    }
  };
  const send = (res, status, data) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  async function connect(session) {
    if (typeof session?.access_token !== "string") throw Error("Invalid session");
    const worker = createWorker({
      session: { access_token: session.access_token },
      model,
    });
    const userKey = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        void worker.terminate();
        reject(Error("Local pairing timed out"));
      }, 60000);
      worker.once("error", () => {
        clearTimeout(timeout);
        reject(Error("Local pairing failed"));
      });
      worker.once("exit", (code) => {
        if (code) {
          clearTimeout(timeout);
          reject(Error("Local pairing stopped"));
        }
      });
      worker.on("message", (m) => {
        if (m.type === "ready") {
          clearTimeout(timeout);
          resolve(m.userKey);
        }
      });
    });
    if (accounts.get(userKey)?.alive) {
      worker.postMessage({ type: "stop" });
      accounts
        .get(userKey)
        .worker.postMessage({ type: "session", accessToken: session.access_token });
      return accounts.get(userKey);
    }
    const current = { worker, streams: new Set(), requests: new Map(), alive: true };
    worker.on("error", () => {
      current.alive = false;
      broadcast(current);
    });
    worker.on("exit", () => {
      current.alive = false;
      broadcast(current);
    });
    worker.on("message", (m) => {
      if (m.type === "failed") console.warn("local_runner_failed", m.operation, m.code);
      if (["changed", "failed"].includes(m.type)) broadcast(current);
      if (m.type === "setup") {
        current.requests.get(m.id)?.(!m.error);
        current.requests.delete(m.id);
      }
    });
    accounts.set(userKey, current);
    worker.postMessage({ type: "wake" });
    return current;
  }
  const server = createServer(async (req, res) => {
    if (!allowedLocalRequest(req, origin)) return send(res, 403, { error: "来源未授权。" });
    for (const [value, session] of sessions) if (session.expires <= Date.now()) dropSession(value);
    const url = new URL(req.url, origin);
    try {
      if (req.method === "GET" && url.pathname === "/status")
        return send(res, 200, {
          available: true,
          model,
          connected: sessionActive(sessions.get(token(req))),
        });
      if (req.method === "POST" && url.pathname === "/connect") {
        if (
          req.headers.origin !== origin ||
          !req.headers["content-type"]?.startsWith("application/json")
        )
          return send(res, 403, { error: "来源未授权。" });
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 24000) throw Error("Request too large");
        }
        const current = await connect(JSON.parse(body));
        const previous = token(req);
        const reuse =
          sessionActive(sessions.get(previous)) && sessions.get(previous).current === current;
        if (previous && !reuse) dropSession(previous);
        const value = reuse ? previous : randomBytes(32).toString("base64url");
        sessions.set(value, { current, expires: Date.now() + 43200000 });
        res.setHeader(
          "set-cookie",
          `${cookieName}=${value}; Path=/soulmate-runtime; HttpOnly; SameSite=Strict; Max-Age=43200`,
        );
        return send(res, 200, { ready: true, model });
      }
      const session = sessions.get(token(req));
      if (!sessionActive(session)) return send(res, 401, { error: "请重新连接本机 Codex。" });
      const current = session.current;
      if (req.method === "POST" && ["/wake", "/setup", "/disconnect"].includes(url.pathname)) {
        if (req.headers.origin !== origin) return send(res, 403, { error: "来源未授权。" });
        if (url.pathname === "/disconnect") {
          dropSession(token(req));
          res.setHeader(
            "set-cookie",
            `${cookieName}=; Path=/soulmate-runtime; HttpOnly; SameSite=Strict; Max-Age=0`,
          );
          return send(res, 200, { ready: false });
        }
        if (["/setup", "/wake"].includes(url.pathname)) {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 24000) throw Error("Request too large");
          }
          const { assistantId, access_token } = JSON.parse(body || "{}");
          if (access_token)
            current.worker.postMessage({ type: "session", accessToken: access_token });
          if (url.pathname === "/wake") {
            current.worker.postMessage({ type: "wake" });
            return send(res, 202, { accepted: true });
          }
          const id = randomUUID();
          const ok = await new Promise((resolve) => {
            const timeout = setTimeout(() => {
              current.requests.delete(id);
              resolve(false);
            }, 20000);
            current.requests.set(id, (value) => {
              clearTimeout(timeout);
              resolve(value);
            });
            current.worker.postMessage({ type: "setup", id, assistantId });
          });
          if (!ok) throw Error("Local setup failed");
        }
        current.worker.postMessage({ type: "wake" });
        return send(res, 202, { accepted: true });
      }
      if (req.method !== "GET" || url.pathname !== "/events")
        return send(res, 404, { error: "Not found" });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      current.streams.add(res);
      res.write("data: {}\n\n");
      const heartbeat = setInterval(() => res.write(": alive\n\n"), 25000);
      req.on("close", () => {
        clearInterval(heartbeat);
        current.streams.delete(res);
      });
    } catch {
      send(res, 503, { error: "本机 Codex 暂未连接，请重新登录后再试。" });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    model,
    server,
    close() {
      for (const a of accounts.values()) {
        a.worker.postMessage({ type: "stop" });
        for (const res of a.streams) res.end();
      }
      server.close();
    },
  };
}
