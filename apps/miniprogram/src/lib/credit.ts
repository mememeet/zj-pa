import type { CreditLedgerEntry } from "@rakazo/contracts/soulmate-client";

export {
  COMMUNITY_CHARTER,
  creditTierMeta,
  formatCreditScore,
  formatPaymentDeadline,
  participantCreditLabel,
} from "@rakazo/contracts/soulmate-client";

export function creditAppealAction(entry: CreditLedgerEntry) {
  if (entry.can_appeal) return { label: "申请复核", newEvidence: false };
  if (entry.can_supplement) return { label: "补交重大新证据", newEvidence: true };
  return null;
}
