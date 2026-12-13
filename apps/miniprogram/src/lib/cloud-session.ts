type WechatAuth = {
  signInWithOpenId(options: { useWxCloud: boolean }): Promise<{ error: unknown }>;
  onAuthStateChange(callback: (event: string) => void): unknown;
};

export function wechatSession(auth: WechatAuth) {
  let pending: Promise<void> | undefined;
  auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") pending = undefined;
  });
  return function ensureSession() {
    if (!pending)
      pending = auth
        .signInWithOpenId({ useWxCloud: false })
        .then(({ error }) => {
          if (error) throw Error("暂时无法登录，请稍后重试。");
        })
        .catch(() => {
          pending = undefined;
          throw Error("暂时无法登录，请稍后重试。");
        });
    return pending;
  };
}
