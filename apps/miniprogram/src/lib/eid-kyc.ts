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
  referrerExtraData?: Record<string, unknown>;
}

interface PendingEid {
  appId: string;
  eidToken: string;
  resolve: (result: EidLaunchResult) => void;
  timer?: ReturnType<typeof setTimeout>;
}

let pendingEid: PendingEid | null = null;

function isCancelError(err: unknown) {
  const msg =
    typeof err === "object" && err && "errMsg" in err
      ? String((err as { errMsg?: string }).errMsg || "")
      : "";
  return /cancel/i.test(msg);
}

function clearPending() {
  if (pendingEid?.timer) clearTimeout(pendingEid.timer);
  pendingEid = null;
}

export function cancelPendingEid() {
  clearPending();
}

export function handleEidAppShow(options?: WechatMiniprogram.App.LaunchShowOption) {
  if (!pendingEid) return;
  const current = pendingEid;
  const referrer = options?.referrerInfo;
  // Resolve on return from the eID mini program or any foreground return so the
  // caller can always confirm the authoritative status from our backend.
  const extraData =
    referrer?.appId === current.appId &&
    referrer.extraData &&
    typeof referrer.extraData === "object"
      ? (referrer.extraData as Record<string, unknown>)
      : undefined;
  clearPending();
  current.resolve({
    eidToken: current.eidToken,
    sandbox: false,
    referrerExtraData: extraData,
  });
}

function openHalfScreen(params: {
  appId: string;
  path: string;
  extraData: Record<string, unknown>;
  envVersion: "develop" | "trial" | "release";
}): Promise<void> {
  const openEmbedded = (
    wx as unknown as {
      openEmbeddedMiniProgram?: (opts: {
        appId: string;
        path?: string;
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
    return { eidToken: session.eidToken, sandbox: true };
  }

  const params = {
    appId: session.appId || "wx0e2cb0b052a91c92",
    path: "pages/index/index",
    extraData: {
      token: session.eidToken,
      eidToken: session.eidToken,
    },
    envVersion: session.envVersion || "release",
  } as const;

  let launched = false;
  if (session.embedded !== false) {
    try {
      await openHalfScreen(params);
      launched = true;
    } catch (err) {
      if (isCancelError(err)) {
        throw new Error("已取消微信实人核身，可随时重新发起。");
      }
    }
  }

  if (!launched) {
    try {
      await openFullMiniProgram(params);
    } catch (err) {
      if (isCancelError(err)) {
        throw new Error("已取消微信实人核身，可随时重新发起。");
      }
      throw new Error("暂时无法打开微信实人核身小程序，请稍后重试或改用手机号实名核验。");
    }
  }

  return new Promise<EidLaunchResult>((resolve) => {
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
      resolve,
      timer,
    };
  });
}
