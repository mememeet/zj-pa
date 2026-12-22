import { sendState } from "../../components/composer/outgoing";
import type { Asset, Thread } from "../../lib/api";
import type {
  BillingMode,
  BillingTargetKind,
  planActions,
  subscriptionView,
} from "../../lib/billing";
import type { MatchCard, MatchOverview, MatchSuggestion } from "../../lib/broker-match";
import type {
  BuyerListingReport,
  DirectBuyerLead,
  DirectConnectCard,
  DirectListingItem,
  SellerBuyerEvaluation,
} from "../../lib/direct-connect";

export const initialData = {
  appearance: "system",
  switching: false,
  entering: false,
  shellStyle: "",
  id: "",
  thread: null as Thread | null,
  messages: [],
  proposals: [] as NonNullable<Thread["proposals"]>,
  jobs: [],
  activity: "",
  text: "",
  attachments: [] as Asset[],
  busy: false,
  operation: "",
  loading: true,
  error: "",
  sheet: "",
  sheetId: "",
  returning: false,
  summary: "",
  confirmed: "",
  progressSummary: "",
  roleLabel: "",
  scrollInto: "",
  scrollTop: 0,
  keyboard: 0,
  voiceOpen: false,
  focusInput: false,
  notice: "",
  noticeLeaving: false,
  sidebar: false,
  selectedProposal: null as NonNullable<Thread["proposals"]>[number] | null,
  proposalConsent: false,
  proposalError: "",
  cards: [],
  uploadingName: "",
  uploadCount: "",
  uploadError: "",
  openingAsset: "",
  ...sendState,
  partialReply: "",
  handoffError: "",
  systemUnread: 0,
  systemBannerTitle: "",
  systemBannerSeverity: "",
  intake: null,
  intakeOpen: false,
  propertyTypes: ["不限", "新房", "二手房"],
  extraFields: false,
  brokerSeed: {},
  chosen: null,
  viewingNote: "",
  matchLeads: null as {
    listings: NonNullable<MatchOverview["listings"]>;
    demands: NonNullable<MatchOverview["demands"]>;
    notice?: string;
    summary: string;
  } | null,
  matchSuggestions: [] as (MatchSuggestion & {
    listingLine: string;
    demandLine: string;
    reasonsText: string;
  })[],
  caseGroups: {} as Record<string, string>,
  matchCards: [] as (MatchCard &
    ReturnType<typeof planActions> & {
      listingLine: string;
      demandLine: string;
      reasonsText: string;
      statusLabel: string;
      canDecline: boolean;
      waitingPeer: boolean;
      canOpenGroup: boolean;
      canViewMedia: boolean;
      isEnded: boolean;
    })[],
  selectedSuggestion: null as
    | (MatchSuggestion & {
        listingLine: string;
        demandLine: string;
        reasonsText: string;
      })
    | null,
  inviteNote: "",
  accountPlan: null as ReturnType<typeof subscriptionView> | null,
  billingSheet: null as {
    kind: BillingTargetKind | "subscribe_only";
    targetId: string;
    title: string;
    listingTitle?: string;
    listingLine?: string;
    brokerLine?: string;
    roleLabel?: string;
    estimate?: string;
    currentPlan?: string;
    reusedPlan?: boolean;
  } | null,
  billingPlan: "" as BillingMode | "",
  billingPurchase: false,
  billingConsent: false,
  billingError: "",
  directRole: "" as "" | "buyer" | "seller",
  directHasDemand: false,
  directPaused: false,
  directDemandId: "",
  directDemandRevision: 0,
  directSellerVisible: false,
  directExact: [] as (DirectListingItem & {
    listingLine: string;
    reasonsText: string;
    relaxHintsText: string;
  })[],
  directRelaxed: [] as (DirectListingItem & {
    listingLine: string;
    reasonsText: string;
    relaxHintsText: string;
  })[],
  directRelaxAdvice: [] as string[],
  directShowRelaxed: false,
  directSellerPrimary: null as {
    id: string;
    revision: number;
    title: string;
    brokerVisible: boolean;
    listingLine: string;
  } | null,
  directBuyerLeads: [] as (DirectBuyerLead & {
    demandLine: string;
    scoreText: string;
    budgetFit: string;
  })[],
  directCards: [] as (DirectConnectCard &
    ReturnType<typeof planActions> & {
      listingLine: string;
      demandLine: string;
      statusLabel: string;
      canDecline: boolean;
      waitingPeer: boolean;
      canOpenGroup: boolean;
      canViewMedia: boolean;
      isEnded: boolean;
      evalScoreText: string;
    })[],
  inspectSheet: null as {
    listing: DirectListingItem | DirectConnectCard["listing"];
    listingLine: string;
    report: BuyerListingReport;
    canRequest: boolean;
  } | null,
  directQuestion: "",
  buyerEvalSheet: null as {
    title: string;
    demandLine: string;
    question: string;
    evaluation: SellerBuyerEvaluation;
  } | null,
  pitchSheet: null as {
    lead: DirectBuyerLead & { demandLine: string };
    listing: { id: string; revision: number; title: string; listingLine: string };
  } | null,
  pitchText: "",
};
