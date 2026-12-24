const { PublicError } = require("../business");
const {
  submitKycVerification,
  initKycEid,
  confirmKycEid,
  resolveKycCapabilities,
} = require("./kyc-verify");
const { generatePropertyPdf } = require("./property-pdf");
const { resolveWechatPhone } = require("./wechat-phone");

const EXTRA_OPS = new Set([
  "submitPropertyInquiry",
  "propertyPdf",
  "wechatPhone",
  "submitKyc",
  "kycEidInit",
  "kycEidConfirm",
]);

function isExtraOp(op) {
  return EXTRA_OPS.has(op);
}

function dispatchExtra(
  op,
  arg,
  { id, string, requireValue, call, getVerifier, box, idHashSecret },
) {
  if (op === "propertyPdf") return generatePropertyPdf(arg);
  if (op === "wechatPhone") return resolveWechatPhone(arg.code);
  if (op === "kycEidInit")
    return initKycEid(arg, {
      string,
      requireValue,
      call,
      getVerifier,
      box,
    });
  if (op === "kycEidConfirm")
    return confirmKycEid(arg, {
      string,
      requireValue,
      call,
      box,
      idHashSecret,
    });
  if (op === "submitKyc")
    return submitKycVerification(arg, {
      id,
      string,
      requireValue,
      call,
      getVerifier,
      box,
      idHashSecret,
    });
  if (op === "submitPropertyInquiry") {
    id(arg.assistantId);
    requireValue(arg.agreed === true, "请先勾选确认提交咨询意向。");
    requireValue(
      string(arg.itemKey || "", 200).length > 0 && string(arg.title || "", 160).length > 0,
      "房源信息不完整，请重新选择。",
    );
    if (arg.phone) {
      const cleanPhone = string(arg.phone, 20);
      requireValue(/^1[3-9]\d{9}$/.test(cleanPhone), "请输入有效的 11 位手机号码。");
      arg.phone = cleanPhone;
    }
    if (arg.visitTime) arg.visitTime = string(arg.visitTime, 120);
    if (arg.note) arg.note = string(arg.note, 600);
    return call(op);
  }
  throw new PublicError("此操作当前不可用。");
}

module.exports = { isExtraOp, dispatchExtra, resolveKycCapabilities };
