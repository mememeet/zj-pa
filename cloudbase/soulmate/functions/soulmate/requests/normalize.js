const crypto = require("node:crypto");
const { PublicError } = require("../business");
const extras = require("../extras");

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const publicOps = new Set([
  "overviewState",
  "overviewName",
  "overviewSend",
  "overviewChoose",
  "overviewGrant",
  "overviewRevoke",
  "overviewRead",
  "space",
  "bootstrap",
  "createAssistant",
  "preferences",
  "state",
  "draft",
  "send",
  "retryRun",
  "cancelRun",
  "saveMemory",
  "deleteMemory",
  "saveConnection",
  "deleteConnection",
  "assetIntent",
  "assetCommit",
  "assetUrl",
  "projectQuestion",
  "newHome",
  "discoverySearch",
  "discoveryResolve",
  "sellerMarket",
  "mandates",
  "brokerIntake",
  "brokerMatch",
  "directConnect",
  "contactFeedback",
  "billing",
  "metroRoutes",
  "businessRead",
  "business",
  "approveProposal",
  "rejectProposal",
  "retryJob",
  "registerRunner",
  "worker",
  "reviewOpsHome",
  "reviewOperation",
  "opsHome",
  "opsBrokerDetail",
  "opsBrokerMaterial",
  "opsListingEvidence",
  "opsOperation",
  "brokerMaterialIntent",
  "brokerMaterialCommit",
  "brokerMaterialUrl",
  "brokerOcrMaterial",
  "brokerVerifyStep",
  "creditProfile",
  "creditFeedback",
  "communityVote",
  "cancelCommitment",
  "requestJury",
  "juryVote",
  "acceptCharter",
  "identityStatus",
  "requestIdentityReview",
  "authorizeIdentityReview",
  "opsIdentityReviews",
  "opsReviewIdentity",
  "submitCreditAppeal",
  "completeCharterQuiz",
  "systemMessages",
  "markSystemMessagesRead",
]);
function requireValue(test, message) {
  if (!test) throw new PublicError(message);
}
function string(value, max = 1000) {
  requireValue(typeof value === "string" && value.trim().length <= max, "输入内容格式或长度有误。");
  return value.trim();
}
function id(value) {
  requireValue(typeof value === "string" && uuid.test(value), "事项编号无效。");
  return value;
}
function normalizeEvent(event) {
  requireValue(
    event &&
      typeof event === "object" &&
      JSON.stringify(event).length < (event.op === "worker" ? 650000 : 40000),
    "请求内容过长。",
  );
  requireValue(publicOps.has(event.op) || extras.isExtraOp(event.op), "此操作当前不可用。");
  const arg = event.input ?? {};
  requireValue(arg && typeof arg === "object" && !Array.isArray(arg), "输入内容格式有误。");
  if (arg.assistantId !== undefined) id(arg.assistantId);
  return {
    op: event.op,
    arg,
    requestId: event.requestId ? id(event.requestId) : crypto.randomUUID(),
  };
}

module.exports = { normalizeEvent, requireValue, string, id };
