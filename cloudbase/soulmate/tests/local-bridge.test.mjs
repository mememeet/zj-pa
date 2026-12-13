import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { allowedLocalRequest, sessionActive, startBridge } from "../local/bridge.mjs";

async function pairedFixture() {
  const workers = [];
  class FixtureWorker extends EventEmitter {
    messages = [];
    constructor(data) {
      super();
      setImmediate(() =>
        this.emit("message", { type: "ready", userKey: data.session.access_token }),
      );
    }
    postMessage(message) {
      this.messages.push(message);
      if (message.type === "stop") this.emit("exit", 0);
    }
  }
  const bridge = await startBridge({
    model: "fixture",
    port: 0,
    createWorker: (data) => {
      const worker = new FixtureWorker(data);
      workers.push(worker);
      return worker;
    },
  });
  const send = (path, { cookie, body, method = "POST" } = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: bridge.server.address().port,
          path,
          method,
          headers: {
            host: "127.0.0.1:19728",
            origin: "http://127.0.0.1:19728",
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
          },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              cookie: res.headers["set-cookie"]?.[0]?.split(";")[0],
              body: JSON.parse(text),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  return { bridge, workers, send };
}

test("local Codex pairing rejects foreign sites and rebinding hosts", () => {
  const origin = "http://127.0.0.1:19728";
  const request = { headers: { host: "127.0.0.1:19728", origin, "sec-fetch-site": "same-origin" } };
  assert.equal(allowedLocalRequest(request, origin), true);
  for (const headers of [
    { origin: "https://evil.example" },
    { host: "evil.example" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ])
    assert.equal(
      allowedLocalRequest({ headers: { ...request.headers, ...headers } }, origin),
      false,
    );
});
test("expired and dead pairings are not reported as connected", () => {
  assert.equal(sessionActive({ expires: Date.now() - 1, current: { alive: true } }), false);
  assert.equal(sessionActive({ expires: Date.now() + 10000, current: { alive: false } }), false);
});
test("re-pairing one browser reuses its cookie so logout closes the actual runner", async () => {
  const f = await pairedFixture();
  try {
    const first = await f.send("/connect", { body: { access_token: "account-a" } });
    const second = await f.send("/connect", {
      cookie: first.cookie,
      body: { access_token: "account-a" },
    });
    assert.equal(first.cookie, second.cookie);
    assert.equal(
      f.workers[0].messages.some((m) => m.type === "stop"),
      false,
    );
    await f.send("/disconnect", { cookie: second.cookie });
    assert.equal(
      f.workers[0].messages.some((m) => m.type === "stop"),
      true,
    );
    assert.equal(
      (await f.send("/status", { cookie: first.cookie, method: "GET" })).body.connected,
      false,
    );
    assert.equal((await f.send("/wake", { cookie: first.cookie })).status, 401);
  } finally {
    f.bridge.close();
  }
});
test("switching accounts revokes the old cookie and cannot reuse its runner", async () => {
  const f = await pairedFixture();
  try {
    const first = await f.send("/connect", { body: { access_token: "account-a" } });
    const second = await f.send("/connect", {
      cookie: first.cookie,
      body: { access_token: "account-b" },
    });
    assert.notEqual(first.cookie, second.cookie);
    assert.equal((await f.send("/wake", { cookie: first.cookie })).status, 401);
    assert.equal((await f.send("/wake", { cookie: second.cookie })).status, 202);
    assert.equal(
      f.workers[0].messages.some((m) => m.type === "stop"),
      true,
    );
  } finally {
    f.bridge.close();
  }
});
test("an unpaired browser cannot wake or subscribe to an account runner", async () => {
  const bridge = await startBridge({ model: "fixture", port: 0 });
  const port = bridge.server.address().port;
  const send = (path, method, origin = "http://127.0.0.1:19728") =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method,
          headers: { host: "127.0.0.1:19728", origin, "content-type": "application/json" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(method === "POST" ? "{}" : undefined);
    });
  try {
    for (const [path, method] of [
      ["/wake", "POST"],
      ["/events", "GET"],
      ["/setup", "POST"],
    ]) {
      assert.equal(await send(path, method), 401);
    }
    assert.equal(await send("/connect", "POST", "https://evil.example"), 403);
  } finally {
    bridge.close();
  }
});
