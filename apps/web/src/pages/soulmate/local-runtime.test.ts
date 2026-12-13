import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { LocalRuntimeConnection } from "./local-runtime";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
function fixture() {
  const server = { available: true, connected: false, failWake: false, token: "access-one" };
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  const request: typeof fetch = async (input, init) => {
    const path = String(input);
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.endsWith("/status"))
      return server.available
        ? json({ available: true, connected: server.connected, model: "fixture" })
        : new Response("Not found", { status: 404 });
    if (path.endsWith("/connect")) {
      server.connected = true;
      return json({ ready: true, model: "fixture" });
    }
    if (path.endsWith("/wake") && server.failWake) {
      server.failWake = false;
      server.connected = false;
      return json({}, 401);
    }
    return json({ accepted: true }, 202);
  };
  const connection = new LocalRuntimeConnection(
    async () => ({ access_token: server.token, refresh_token: "never-send-this" }),
    request,
  );
  return { connection, server, calls, request };
}
describe("local model pairing recovery", () => {
  it("calls the host fetch without binding the connection as its receiver", async () => {
    const f = fixture();
    vi.stubGlobal("fetch", function (this: unknown, ...args: Parameters<typeof fetch>) {
      expect(this).not.toBeInstanceOf(LocalRuntimeConnection);
      return f.request(...args);
    });
    try {
      const connection = new LocalRuntimeConnection(async () => ({ access_token: "access" }));
      expect(await connection.ensure()).toMatchObject({ ready: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("repairs a cached pairing after the local process restarts", async () => {
    const f = fixture();
    await f.connection.ensure();
    await f.connection.ensure();
    expect(f.calls.filter((c) => c.path.endsWith("/connect"))).toHaveLength(1);
    f.server.connected = false;
    expect(await f.connection.ensure()).toMatchObject({ ready: true, paired: true });
    expect(f.calls.filter((c) => c.path.endsWith("/connect"))).toHaveLength(2);
    expect(JSON.stringify(f.calls)).not.toContain("never-send-this");
  });
  it("does not cache an absent local service as permanently unavailable", async () => {
    const f = fixture();
    f.server.available = false;
    expect(await f.connection.ensure()).toBeUndefined();
    f.server.available = true;
    expect(await f.connection.ensure()).toMatchObject({ ready: true });
  });
  it("repairs one expired cookie and sends the current short-lived token", async () => {
    const f = fixture();
    await f.connection.ensure();
    f.server.failWake = true;
    f.server.token = "renewed-access";
    await f.connection.action("wake");
    expect(f.calls.filter((c) => c.path.endsWith("/connect"))).toHaveLength(2);
    expect(f.calls.at(-1)?.body).toEqual({ access_token: "renewed-access" });
  });
  it("shares a pending handshake, then rejects its result after logout", async () => {
    const response = deferred<Response>();
    const f = fixture();
    const request: typeof fetch = (path, init) =>
      String(path).endsWith("/connect") ? response.promise : f.request(path, init);
    const session = vi.fn(async () => ({ access_token: "access" }));
    const connection = new LocalRuntimeConnection(session, request);
    const first = connection.ensure();
    expect(connection.ensure()).toBe(first);
    await vi.waitFor(() => expect(session).toHaveBeenCalled());
    connection.reset();
    response.resolve(json({ ready: true, model: "fixture" }));
    await expect(first).rejects.toThrow("登录状态已变化");
    expect(connection.ready).toBe(false);
  });
  it("a stream disconnect shares the active repair instead of cancelling it as a logout", async () => {
    const response = deferred<Response>();
    const f = fixture();
    const session = vi.fn(async () => ({ access_token: "access" }));
    const connection = new LocalRuntimeConnection(session, (path, init) =>
      String(path).endsWith("/connect") ? response.promise : f.request(path, init),
    );
    const pairing = connection.ensure();
    await vi.waitFor(() => expect(session).toHaveBeenCalled());
    connection.invalidate();
    expect(connection.ensure()).toBe(pairing);
    response.resolve(json({ ready: true, model: "fixture" }));
    expect(await pairing).toMatchObject({ ready: true });
  });
  it("drops local readiness even when the disconnected service cannot be reached", async () => {
    const f = fixture();
    const request: typeof fetch = (path, init) =>
      String(path).endsWith("/disconnect")
        ? Promise.reject(Error("offline"))
        : f.request(path, init);
    const connection = new LocalRuntimeConnection(
      async () => ({ access_token: "access" }),
      request,
    );
    await connection.ensure();
    await expect(connection.disconnect()).rejects.toThrow("offline");
    expect(connection.ready).toBe(false);
  });
});
