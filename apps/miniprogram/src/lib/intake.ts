import type { Thread } from "@rakazo/contracts/soulmate-client";
import { intakeSummary } from "@rakazo/contracts/soulmate-client";

export { intakeSummary };
export function intakeCard(thread: Thread, confirmed: string) {
  const { fields, location, criteria, change, serviceLocation, service, started } =
    intakeSummary(thread);
  const { broker, demand } = thread.business;
  if (thread.assistant.role === "buyer") {
    if (!demand && !confirmed) return;
    if (confirmed && !fields.city) return;
    return {
      kind: fields.city ? "properties" : "demand",
      icon: "house",
      label: change ? "我的购房需求 · 修改仅自己可见" : "我的购房需求",
      title: [location, criteria].filter(Boolean).join(" · ") || "查看找房条件",
      note: fields.city ? "查看匹配房源" : "补充找房城市",
    };
  }
  if (!started) return;
  const label = [serviceLocation, service.name, service.organization].filter(Boolean).join(" · ");
  const state: Record<string, string> = {
    pending: "服务资料审核中",
    returned: "服务资料待补正",
    approved: "服务资料已通过",
    rejected: "入驻申请未通过",
    suspended: "经纪服务已暂停",
  };
  const missing = [
    !service.city && "服务城市",
    !service.name && "姓名",
    !thread.business.brokerDraft?.area && "服务区域",
  ].filter(Boolean);
  const guidance = missing.length ? `${missing.join("、")}待补充` : "身份与行业资格证待核验";
  return {
    kind: "broker",
    icon: "briefcase-business",
    label: label || "我的服务资料",
    title: broker
      ? state[broker.status] || "查看服务资料"
      : missing.length
        ? "完善服务资料"
        : "补充核验资料",
    note: broker
      ? broker.review_note || (broker.status === "approved" ? "查看授权需求" : "")
      : guidance,
  };
}
