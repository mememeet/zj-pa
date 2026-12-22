import type { Thread } from "../../lib/api";
import { object } from "../../lib/detail-values";

const actions = new Map([
  ["create", "保存找房需求"],
  ["append", "补充找房需求"],
  ["privateNote", "添加私人备注"],
  ["save", "更新找房条件"],
  ["confirm", "共享找房需求"],
  ["accept", "接受经纪人跟进"],
  ["withdraw", "撤回需求共享"],
  ["ask", "咨询房源"],
  ["answer", "答复房源咨询"],
  ["publish", "提交房源发布申请"],
  ["unlist", "下架房源"],
  ["applyBroker", "提交经纪人入驻申请"],
  ["offer", "申请跟进需求"],
  ["brokerUpdate", "更新跟进记录"],
  ["draftCreate", "新建房屋草稿"],
  ["draftClaim", "认领房屋草稿"],
  ["draftSave", "修改房屋草稿"],
  ["draftSubmit", "提交房屋审核"],
  ["draftAssist", "整理房屋资料"],
  ["demandAssist", "整理找房需求"],
  ["open", "发起房源咨询"],
  ["humanAnswer", "提交本人核实答复"],
  ["connectConfirm", "确认本次对接"],
  ["payRequest", "申请开通会话"],
  ["message", "发送共同会话消息"],
  ["book", "提出看房时间"],
  ["bookingReply", "回复看房预约"],
  ["bookingAccept", "回复改期"],
  ["visit", "提交看房反馈"],
  ["terms", "提出交易条件"],
  ["termsConfirm", "确认交易条件"],
  ["handling", "选择办理方式"],
  ["serviceReply", "回复办理委托"],
  ["serviceProgress", "更新办理进展"],
  ["serviceAck", "确认办理服务完成"],
  ["evidence", "记录办理凭据"],
  ["resultConfirm", "确认交割结果"],
  ["sold", "确认结束销售"],
  ["delegate", "授权经纪人跟进"],
  ["jointConsent", "变更共同会话授权"],
  ["revoke", "撤回经纪授权"],
  ["resume", "恢复自主办理"],
  ["expire", "经纪授权到期"],
  ["redCard", "暂停经纪服务资格"],
  ["listingChange", "变更房源信息"],
  ["reconfirm", "重新确认对接条件"],
  ["close", "关闭本次对接"],
  ["refund", "核对退款"],
  ["brokerConnect", "申请与经纪人对接"],
  ["brokerConfirm", "确认经纪对接"],
  ["brokerPayRequest", "申请开通经纪会话"],
  ["brokerMessage", "发送经纪会话消息"],
  ["intent", "确认继续沟通的意愿"],
  ["expireInvitation", "对接邀请到期"],
  ["saveMemory", "保存私人记忆"],
]);

export function businessLabel(label = "", action?: unknown) {
  if (/[\u4e00-\u9fff]/.test(label))
    return label.replace(/\s+([a-zA-Z]+)$/, (suffix, code) =>
      actions.has(code) ? " · " + actions.get(code) : suffix,
    );
  // Older broker events omit the structured payload and keep only the action as text.
  const key = typeof action === "string" && action ? action : label;
  return actions.get(key.trim()) || "安家事项";
}

export function eventBody(message: Thread["messages"][number], thread: Thread) {
  if (
    message === thread.messages[0] &&
    message.kind === "assistant" &&
    thread.assistant.role === "broker" &&
    thread.business.broker?.status === "approved" &&
    /准备审核资料|服务范围和从业信息/.test(message.body)
  )
    return "你的经纪服务资料已通过审核。可查看获授权的需求，核对每项委托允许办理的事项。";
  return message.kind === "event"
    ? businessLabel(message.body, object(message.parts?.[0]).action)
    : message.body;
}
