import type { Thread } from "@rakazo/contracts/soulmate-client";
export const roleName = (role: string) =>
  ({ buyer: "买家", seller: "卖家", broker: "经纪人" })[role] || "";
export function confirmedSummary(assistant: Thread["assistant"], current?: Record<string, string>) {
  if (assistant.role !== "buyer") return "";
  const facts = assistant.facts || {};
  const saved = (key: string) => {
    const value = facts[key]?.trim();
    if (!value || ["待确认", "不限", "未确定", "待补充"].includes(value)) return "";
    if (current && key !== "city" && current[key]?.trim() !== value) return "";
    return value;
  };
  const area = saved("area"),
    budget = saved("budget"),
    rooms = saved("rooms");
  if (!area && !budget && !rooms) return "";
  return [area || saved("city"), budget, rooms].filter(Boolean).join(" · ");
}
