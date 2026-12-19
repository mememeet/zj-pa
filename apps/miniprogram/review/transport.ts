import { createFixtureClient } from "./fixture";

declare const __REVIEW_SCENARIO__: string;
let selected = "",
  client: ReturnType<typeof createFixtureClient>;
function current() {
  const scenario = wx.getStorageSync("soulmate:review:scenario") || __REVIEW_SCENARIO__;
  if (scenario !== selected) {
    selected = scenario;
    client = createFixtureClient(scenario);
  }
  return client;
}
export function initialize() {
  current();
  wx.setStorageSync("soulmate:entered", true);
}
export async function invoke(data: {
  op: string;
  input: Record<string, unknown>;
  requestId: string;
}) {
  try {
    // The review bundle can replay a sanitized, read-only snapshot from the
    // isolated SQL suite. This transport is excluded from release builds.
    const action = String(data.input?.action || "");
    if (
      ["list", "overview", "status", "chatState", "groupState"].includes(action) ||
      ["creditProfile", "systemMessages", "state", "bootstrap"].includes(data.op)
    ) {
      const snapshot = wx.getStorageSync("soulmate:review:readback");
      const key = data.op + "/" + action;
      if (snapshot && Object.keys(snapshot).includes(key))
        return { result: { data: snapshot[key] } };
    }
    if (data.op === "newHome" && action === "list")
      return { result: { data: { offers: [], cases: [], assigned: false } } };
    const result = await current().call(data.op, data.input, data.requestId);
    wx.setStorageSync("soulmate:review:ledger", current().ledger);
    return { result: { data: result } };
  } catch (error) {
    return {
      result: {
        error: { message: error instanceof Error ? error.message : "本地场景暂时不可用。" },
      },
    };
  }
}
export async function uploadBytes() {
  await new Promise((resolve) => setTimeout(resolve, 650));
}
export async function previewAsset(_url: string, asset: { mime: string; name: string }) {
  await wx.showModal({
    title: asset.name,
    content:
      asset.mime === "text/plain"
        ? "本地素材正文：仅用于验收预览与返回流程。"
        : "本地素材预览已打开。",
    showCancel: false,
  });
}
