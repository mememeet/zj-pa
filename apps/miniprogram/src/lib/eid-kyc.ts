export interface EidLaunchSession {
  eidToken: string;
  appId: string;
  envVersion?: "develop" | "trial" | "release";
  embedded?: boolean;
  sandbox?: boolean;
}

export interface EidLaunchResult {
  eidToken: string;
  sandbox: boolean;
  verifyDone?: boolean;
  referrerExtraData?: Record<string, unknown>;
}

const EID_APP_ID = "wx0e2cb0b052a91c92";
const STORAGE_KEY = "soulmate:pending_eid_session";

interface StoredEidSession {
  eidToken: string;
  appId: string;
  createdAt: number;
}

interface PendingEid {
  appId: string;
  eidToken: string;
  resolve: (result: EidLaunchResult) => void;
  timer?: ReturnType<typeof setTimeout>;
  fallbackTimer?: ReturnType<typeof setTimeout>;
}

type VerifyDoneListener = (result: EidLaunchResult) => void;

let pendingEid: PendingEid | null = null;
let appShowListenerRegistered = false;
let returningFromEidUntil = 0;
let lastCompletedToken = "";
const verifyDoneListeners = new Set<VerifyDoneListener>();

export function onEidVerifyDone(listener: VerifyDoneListener): () => void {
  verifyDoneListeners.add(listener);
  return () => {
    verifyDoneListeners.delete(listener);
  };
}

function isCancelError(err: unknown) {
  const msg =
    typeof err === "object" && err && "errMsg" in err
      ? String((err as { errMsg?: string }).errMsg || "")
      : "";
  return /cancel/i.test(msg);
}

function isGestureError(err: unknown) {
  const msg =
    typeof err === "object" && err && "errMsg" in err
      ? String((err as { errMsg?: string }).errMsg || "")
      : "";
  return /tap|gesture|user.*click|interact/i.test(msg);
}

export class EidGestureRequiredError extends Error {
  readonly session: EidLaunchSession;
  constructor(session: EidLaunchSession) {
    super("核身会话已就绪，请点击下方按钮进入微信实人核身。");
    this.name = "EidGestureRequiredError";
    this.session = session;
  }
}

export function savePendingEidSession(eidToken: string, appId = EID_APP_ID) {
  try {
    wx.setStorageSync(STORAGE_KEY, {
      eidToken,
      appId,
      createdAt: Date.now(),
    } satisfies StoredEidSession);
  } catch {}
}

export function loadPendingEidSession(): StoredEidSession | null {
  try {
    const raw = wx.getStorageSync(STORAGE_KEY) as StoredEidSession | undefined;
    if (!raw?.eidToken || !raw?.createdAt) return null;
    // EidToken expires after 600s on Tencent Cloud.
    if (Date.now() - raw.createdAt > 10 * 60 * 1000) {
      clearPendingEidSession();
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function clearPendingEidSession() {
  try {
    wx.removeStorageSync(STORAGE_KEY);
  } catch {}
}

export function isReturningFromEid() {
  return Date.now() < returningFromEidUntil;
}

function clearPending() {
  if (pendingEid?.timer) clearTimeout(pendingEid.timer);
  if (pendingEid?.fallbackTimer) clearTimeout(pendingEid.fallbackTimer);
  pendingEid = null;
}

export function cancelPendingEid() {
  clearPending();
}

export function initEidListener() {
  if (appShowListenerRegistered) return;
  const onAppShow = (
    wx as unknown as {
      onAppShow?: (cb: (options: WechatMiniprogram.App.LaunchShowOption) => void) => void;
    }
  ).onAppShow;
  if (typeof onAppShow === "function") {
    appShowListenerRegistered = true;
    onAppShow((options) => {
      handleEidAppShow(options);
    });
  }
}

export function handleEidAppShow(options?: WechatMiniprogram.App.LaunchShowOption) {
  const referrer = options?.referrerInfo;
  const expectedAppId = pendingEid?.appId || EID_APP_ID;
  const isOfficialEidReturn =
    options?.scene === 1038 &&
    referrer?.appId === expectedAppId &&
    referrer.extraData &&
    typeof referrer.extraData === "object";

  if (isOfficialEidReturn) {
    returningFromEidUntil = Date.now() + 3000;
    const extraData = referrer.extraData as Record<string, unknown>;
    const stored = loadPendingEidSession();
    const returnedToken =
      typeof extraData.token === "string" && extraData.token
        ? extraData.token
        : pendingEid?.eidToken || stored?.eidToken || "";
    const verifyDone = typeof extraData.verifyDone === "boolean" ? extraData.verifyDone : undefined;
    const result: EidLaunchResult = {
      eidToken: returnedToken,
      sandbox: false,
      verifyDone,
      referrerExtraData: extraData,
    };

    if (pendingEid && (!returnedToken || returnedToken === pendingEid.eidToken)) {
      const current = pendingEid;
      clearPending();
      if (verifyDone && returnedToken) lastCompletedToken = returnedToken;
      current.resolve({ ...result, eidToken: returnedToken || current.eidToken });
      return;
    }

    // Even if pendingEid already settled early (e.g., transient non-1038 onAppShow
    // during half-screen/camera transition), still forward a confirmed verifyDone
    // return to active listeners so verification always finishes cleanly.
    if (verifyDone && returnedToken && returnedToken !== lastCompletedToken) {
      lastCompletedToken = returnedToken;
      for (const listener of verifyDoneListeners) {
        try {
          listener(result);
        } catch {}
      }
    }
    return;
  }

  if (!pendingEid) return;
  const current = pendingEid;

  // Non-1038 foreground return (e.g., user dismissed half-screen via X or system dialog closed).
  // Wait 2s in case the official scene=1038 event arrives right after; if it does not, unblock
  // the UI while keeping verifyDoneListeners active if eID finishes later.
  if (current.fallbackTimer) clearTimeout(current.fallbackTimer);
  current.fallbackTimer = setTimeout(() => {
    if (pendingEid?.eidToken === current.eidToken) {
      clearPending();
      current.resolve({
        eidToken: current.eidToken,
        sandbox: false,
        verifyDone: undefined,
      });
    }
  }, 2000);
}

function openHalfScreen(params: {
  appId: string;
  path: string;
  allowFullScreen: boolean;
  extraData: Record<string, unknown>;
  envVersion: "develop" | "trial" | "release";
}): Promise<void> {
  const openEmbedded = (
    wx as unknown as {
      openEmbeddedMiniProgram?: (opts: {
        appId: string;
        path?: string;
        allowFullScreen?: boolean;
        extraData?: Record<string, unknown>;
        envVersion?: "develop" | "trial" | "release";
        success?: () => void;
        fail?: (err: unknown) => void;
      }) => void;
    }
  ).openEmbeddedMiniProgram;

  if (typeof openEmbedded !== "function") {
    return Promise.reject(new Error("EMBEDDED_UNSUPPORTED"));
  }
  return new Promise((resolve, reject) => {
    openEmbedded({
      ...params,
      success: () => resolve(),
      fail: (err) => reject(err),
    });
  });
}

function openFullMiniProgram(params: {
  appId: string;
  path: string;
  extraData: Record<string, unknown>;
  envVersion: "develop" | "trial" | "release";
}): Promise<void> {
  return new Promise((resolve, reject) => {
    wx.navigateToMiniProgram({
      ...params,
      success: () => resolve(),
      fail: (err) => reject(err),
    });
  });
}

export async function launchEidMiniProgram(session: EidLaunchSession): Promise<EidLaunchResult> {
  if (session.sandbox) {
    return { eidToken: session.eidToken, sandbox: true, verifyDone: true };
  }

  initEidListener();

  // Exact launch contract verified against Tencent official mp_ecard_sdk v1.0.13:
  // appId: wx0e2cb0b052a91c92, path: pages/huiyan/index,
  // extraData: { useHuiyan: true, huiyanToken: eidToken }.
  const params = {
    appId: session.appId || EID_APP_ID,
    path: "pages/huiyan/index",
    allowFullScreen: true,
    extraData: {
      useHuiyan: true,
      huiyanToken: session.eidToken,
    },
    envVersion: session.envVersion || "release",
  } as const;

  // Register pending listener & persist token BEFORE triggering navigation so fast
  // return events or page recreations can never drop the session.
  let resolveReturn!: (result: EidLaunchResult) => void;
  const returnPromise = new Promise<EidLaunchResult>((resolve) => {
    resolveReturn = resolve;
  });
  clearPending();
  const timer = setTimeout(
    () => {
      if (pendingEid?.eidToken === session.eidToken) {
        const current = pendingEid;
        clearPending();
        current.resolve({ eidToken: current.eidToken, sandbox: false });
      }
    },
    10 * 60 * 1000,
  );
  pendingEid = {
    appId: params.appId,
    eidToken: session.eidToken,
    resolve: resolveReturn,
    timer,
  };
  savePendingEidSession(session.eidToken, params.appId);

  let launched = false;
  let lastErr: unknown = null;
  if (session.embedded !== false) {
    try {
      await openHalfScreen(params);
      launched = true;
    } catch (err) {
      lastErr = err;
      if (isCancelError(err)) {
        clearPending();
        clearPendingEidSession();
        throw new Error("已取消微信实人核身，可随时重新发起。");
      }
    }
  }

  if (!launched) {
    try {
      await openFullMiniProgram(params);
      launched = true;
    } catch (err) {
      lastErr = err;
      clearPending();
      if (isCancelError(err)) {
        clearPendingEidSession();
        throw new Error("已取消微信实人核身，可随时重新发起。");
      }
      if (isGestureError(err) || isGestureError(lastErr)) {
        throw new EidGestureRequiredError(session);
      }
      clearPendingEidSession();
      throw new Error("暂时无法打开微信实人核身小程序，请稍后重试或改用手机号实名核验。");
    }
  }

  return returnPromise;
}
