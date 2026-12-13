interface Session {
  access_token?: string;
}
export interface LocalRuntimeState {
  ready: boolean;
  model: string;
  paired?: boolean;
}

/** An event or user action checks the pairing; no periodic browser reads. */
export class LocalRuntimeConnection {
  private pending?: Promise<LocalRuntimeState | undefined>;
  private generation = 0;
  private connected = false;
  constructor(
    private readonly session: () => Promise<Session | null | undefined>,
    private readonly request: typeof fetch = (input, init) => fetch(input, init),
  ) {}
  get ready() {
    return this.connected;
  }
  invalidate() {
    this.connected = false;
  }
  reset() {
    this.generation++;
    this.connected = false;
    this.pending = undefined;
  }
  ensure() {
    if (this.pending) return this.pending;
    const generation = this.generation;
    const pending = this.pair(generation).finally(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    this.pending = pending;
    return pending;
  }
  private async pair(generation: number): Promise<LocalRuntimeState | undefined> {
    const response = await this.request("/soulmate-runtime/status");
    if (generation !== this.generation) throw Error("登录状态已变化，请重新打开当前事项。");
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      this.connected = false;
      return;
    }
    const status = await response.json();
    if (!status.available) {
      this.connected = false;
      return;
    }
    if (status.connected && this.connected) return { ready: true, model: status.model };
    const session = await this.session();
    if (!session?.access_token) {
      this.connected = false;
      return;
    }
    if (generation !== this.generation) throw Error("登录状态已变化，请重新打开当前事项。");
    const result = await this.request("/soulmate-runtime/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ access_token: session.access_token }),
    });
    if (!result.ok) throw Error("本机 Codex 连接未完成，请检查本地工作台服务后重试。");
    const state = await result.json();
    if (generation !== this.generation) throw Error("登录状态已变化，请重新打开当前事项。");
    this.connected = state.ready === true;
    return { ready: this.connected, model: state.model, paired: true };
  }
  async action(path: "wake" | "setup", input: Record<string, unknown> = {}) {
    if (!(await this.ensure())?.ready) throw Error("本机执行器暂未连接。");
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await this.session();
      if (!session?.access_token) throw Error("请先登录。");
      const response = await this.request(`/soulmate-runtime/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, access_token: session.access_token }),
      });
      if (response.ok) return;
      if (response.status !== 401 || attempt) throw Error("本机 Codex 暂未连接，请重试。");
      this.invalidate();
      if (!(await this.ensure())?.ready) throw Error("本机执行器暂未连接。");
    }
  }
  async disconnect() {
    const hadConnection = this.connected || !!this.pending;
    this.reset();
    if (hadConnection) await this.request("/soulmate-runtime/disconnect", { method: "POST" });
  }
}
