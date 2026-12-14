const { PublicError } = require("./business");

// The search tool accepts structured public filters only, never a conversation.
async function dispatch(owner, op, arg, _requestId, rpc) {
  const resolve = op === "discoveryResolve";
  const allowed = resolve ? ["ref"] : ["city", "district", "project"];
  if (
    !Object.hasOwn(arg, allowed[0]) ||
    Object.keys(arg).some(
      (k) =>
        !allowed.includes(k) ||
        typeof arg[k] !== "string" ||
        !arg[k].trim() ||
        arg[k].length > 48 ||
        (resolve
          ? !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(arg[k])
          : /[0-9]{7}|[/:@]/.test(arg[k])),
    )
  )
    throw new PublicError("请核对公开项目查询条件。");
  return rpc(owner, op, arg, null);
}
module.exports = { dispatch };
