const { PublicError } = require("./business");

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const id = (v) => typeof v === "string" && uuid.test(v);
const version = (v) => Number.isSafeInteger(v) && v >= 0 && v < 2147483647;

async function dispatch(owner, op, arg, requestId, rpc) {
  const invalid = () => {
    throw new PublicError("请重新打开房屋详情，核对当前状态。");
  };
  if (
    op !== "sellerMarket" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    !id(arg?.assistantId) ||
    !version(arg.revision) ||
    !arg.revision
  )
    invalid();
  const input = { assistantId: arg.assistantId, action: arg.action, revision: arg.revision };
  if (arg.action === "compare" && id(arg.draft)) input.draft = arg.draft;
  else if (id(arg.listing)) input.listing = arg.listing;
  else invalid();

  switch (arg.action) {
    case "visibility":
      if (typeof arg.brokerVisible !== "boolean" || !version(arg.consentVersion)) invalid();
      input.brokerVisible = arg.brokerVisible;
      input.consentVersion = arg.consentVersion;
      break;
    case "photo":
      if (!version(arg.index) || arg.index >= 8) invalid();
      input.index = arg.index;
      break;
    case "video":
      if (!version(arg.index) || arg.index >= 3) invalid();
      input.index = arg.index;
      break;
    case "compare":
    case "correct":
      break;
    case "deed":
      if (
        typeof arg.evidenceRef !== "string" ||
        !arg.evidenceRef.trim() ||
        arg.evidenceRef.trim().length > 200
      )
        invalid();
      input.evidenceRef = arg.evidenceRef.trim();
      break;
    default:
      invalid();
  }
  if (Object.keys(arg).some((key) => !Object.hasOwn(input, key))) invalid();
  const write = arg.action === "visibility" || arg.action === "correct" || arg.action === "deed";
  if (write && !id(requestId)) invalid();
  return rpc(owner, op, input, write ? requestId : null);
}

module.exports = { dispatch };
