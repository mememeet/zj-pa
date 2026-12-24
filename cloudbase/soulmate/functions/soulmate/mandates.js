const { PublicError } = require("./business");

const uuid = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const version = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const exclusive = { id: uuid, exclusiveVersion: version };
const actions = {
  accept: exclusive,
  confirmExclusive: exclusive,
  releaseExclusive: exclusive,
  renewExclusive: exclusive,
  resign: exclusive,
  recommendations: {
    source: uuid,
    recommendationVersion: version,
    enabled: (value) => typeof value === "boolean",
  },
  list: {},
  grant: {
    source: uuid,
    broker: uuid,
    scope: (value) => ["prepare", "post"].includes(value),
    consentVersion: (value) => value === 0 || version(value),
  },
  prepare: {
    id: uuid,
    focus: (value) => ["area", "rooms", "price", "budget", "city"].includes(value),
  },
  confirm: { id: uuid },
  post: { id: uuid },
  revoke: { id: uuid },
  respond: { id: uuid, listing: uuid, listingRevision: version },
};

async function dispatch(owner, op, arg, requestId, rpc) {
  if (
    op !== "mandates" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    owner.length >= 300 ||
    !arg ||
    typeof arg !== "object" ||
    Array.isArray(arg) ||
    typeof arg.action !== "string" ||
    !Object.hasOwn(actions, arg.action)
  )
    throw new PublicError("请选择有效的委托操作。");
  const write = arg.action !== "list";
  if (write && !uuid(requestId)) throw new PublicError("缺少操作编号。");
  const fields = {
    assistantId: uuid,
    ...(write ? { agreed: (value) => value === true, revision: version } : {}),
    ...actions[arg.action],
  };
  const optional =
    arg.action === "grant"
      ? {
          enableRecommendations: (value) => typeof value === "boolean",
          recommendationVersion: version,
        }
      : arg.action === "recommendations"
        ? {
            syncShare: (value) => typeof value === "boolean",
          }
        : {};
  const allowedKeys = new Set(["action", ...Object.keys(fields), ...Object.keys(optional)]);
  const hasOptionalRec =
    Object.hasOwn(arg, "enableRecommendations") || Object.hasOwn(arg, "recommendationVersion");
  if (
    !Object.hasOwn(arg, "action") ||
    !Object.keys(arg).every((key) => allowedKeys.has(key)) ||
    !Object.entries(fields).every(([key, check]) => Object.hasOwn(arg, key) && check(arg[key])) ||
    !Object.entries(optional).every(
      ([key, check]) => !Object.hasOwn(arg, key) || check(arg[key]),
    ) ||
    (hasOptionalRec &&
      arg.enableRecommendations === true &&
      !Object.hasOwn(arg, "recommendationVersion"))
  )
    throw new PublicError("请核对委托对象、版本和授权范围。");
  return rpc(owner, op, arg, requestId);
}

module.exports = { dispatch };
