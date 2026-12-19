const { createHash } = require("node:crypto");
const { PublicError } = require("./business");

// Only call with the platform SDK's context, never fields from the request body.
function callerIdentity(platform) {
  if (platform?.WX_APPID && platform?.WX_OPENID) {
    const app = platform.WX_APPID,
      open = platform.WX_OPENID;
    if (!/^wx[0-9a-f]{16}$/i.test(app) || typeof open !== "string" || open.length > 256)
      throw new PublicError("微信登录状态无效，请重新打开小程序。");
    return `wechat:${createHash("sha256").update(`${app}:${open}`).digest("hex")}`;
  }
  if (typeof platform?.TCB_UUID === "string" && platform.TCB_UUID) return platform.TCB_UUID;
  throw new PublicError("请先登录。");
}
function brokerCity(value) {
  const city = value.trim().replace(/市$/, "");
  if (!/^[一-龥]{2,12}$/.test(city) || ["不限", "全国", "待确认"].includes(city))
    throw new PublicError("请填写一座服务城市。");
  return city;
}
module.exports = { callerIdentity, brokerCity };
