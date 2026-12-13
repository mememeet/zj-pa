const tcb = require("@cloudbase/node-sdk");
const { createRecognizer } = require("./recognize");
const recognize = createRecognizer(process.env, globalThis.fetch || require("undici").fetch);
exports.main = async (event, context) => {
  const parsed = tcb.parseContext(context);
  const auth = parsed.environment || parsed.environ || {};
  const app = process.env.MINI_APP_ID;
  const uid = auth.TCB_UUID || (app && auth.WX_APPID === app && auth.WX_OPENID);
  return recognize(uid, event);
};
