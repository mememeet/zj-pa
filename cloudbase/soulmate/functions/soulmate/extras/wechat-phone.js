const { PublicError } = require("../business");

let cachedToken = { value: "", expiresAt: 0 };

async function getAccessToken(appId, secret) {
  if (cachedToken.value && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const res = await fetch(
    `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(secret)}`,
  );
  const data = await res.json();
  if (!res.ok || !data?.access_token) {
    throw new PublicError("当前环境暂不支持微信手机号快捷获取，请手动输入 11 位手机号。");
  }
  cachedToken = {
    value: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000,
  };
  return cachedToken.value;
}

async function resolveWechatPhone(code) {
  const cleanCode = String(code || "").trim();
  if (!cleanCode || cleanCode.length > 256) {
    throw new PublicError("手机号授权凭证无效，请手动输入 11 位手机号。");
  }
  const appId = (process.env.WECHAT_APP_ID || process.env.WX_APPID || "").trim();
  const secret = (process.env.WECHAT_APP_SECRET || "").trim();
  if (!appId || !secret) {
    throw new PublicError("当前环境未开通微信手机号快捷获取，请手动输入 11 位手机号。");
  }
  const token = await getAccessToken(appId, secret);
  const res = await fetch(
    `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: cleanCode }),
    },
  );
  const data = await res.json();
  const phone = data?.phone_info?.purePhoneNumber || data?.phone_info?.phoneNumber || "";
  if (!res.ok || data?.errcode !== 0 || !/^1[3-9]\d{9}$/.test(phone)) {
    throw new PublicError("未能获取微信手机号，请手动输入 11 位手机号。");
  }
  return { phone };
}

module.exports = { resolveWechatPhone };
