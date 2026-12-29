import { sendState } from "../../components/composer/outgoing";
import type { Asset, Thread } from "../../lib/api";
import type {
  BillingMode,
  BillingTargetKind,
  planActions,
  subscriptionView,
} from "../../lib/billing";
import type { MatchCard, MatchOverview, MatchSuggestion } from "../../lib/broker-match";
import type { UploadFile } from "../../lib/chat-files";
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
  charterMode: "",
  charterAccepted: false,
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
  sellerHint: "",
  revisitSummary: null as {
    title: string;
    lines: string[];
    primaryLabel: string;
    primaryKind: string;
    primaryId?: string;
    secondaryEdit?: boolean;
  } | null,
  propertyTypes: ["不限", "新房", "二手房"],
  cityOptions: [
    "上海",
    "北京",
    "深圳",
    "广州",
    "杭州",
    "南京",
    "苏州",
    "成都",
    "武汉",
    "厦门",
    "重庆",
    "天津",
    "西安",
    "长沙",
    "宁波",
    "合肥",
  ],
  areaOptions: [
    "全部区域",
    "浦东新区",
    "徐汇区",
    "静安区",
    "黄浦区",
    "长宁区",
    "普陀区",
    "虹口区",
    "杨浦区",
    "闵行区",
    "宝山区",
    "嘉定区",
    "松江区",
    "青浦区",
    "奉贤区",
    "金山区",
    "崇明区",
  ],
  budgetOptions: [
    "不限",
    "200万以内",
    "200-300万",
    "300-500万",
    "500-800万",
    "800-1000万",
    "1000-1500万",
    "1500万以上",
  ],
  sizeOptions: ["不限", "50平以内", "50-70平", "70-90平", "90-120平", "120-150平", "150平以上"],
  roomsOptions: ["不限", "一房", "两房", "三房", "四房", "五房及以上"],
  sellerRoomsOptions: [
    "一房一厅",
    "两房一厅",
    "两房两厅",
    "三房一厅",
    "三房两厅一卫",
    "三房两厅两卫",
    "四房两厅两卫",
    "五房及以上",
  ],
  orientationOptions: ["南北通透", "朝南", "东南", "西南", "东西向", "朝东", "朝西", "朝北"],
  decorationOptions: ["毛坯", "简装", "精装", "豪装"],
  extraFields: false,
  brokerSeed: {},
  chosen: null,
  chosenInquired: false,
  viewingNote: "",
  routeCards: [] as ReturnType<typeof import("../../lib/broker-match").resaleCard>[],
  assignedBuyer: false,
  showDirect: false,
  routeBuyer: false,
  routeSeller: false,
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
  directIsNewHome: false,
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
  directHomes: [] as {
    id: string;
    revision: number;
    title: string;
    listingLine: string;
    brokerVisible: boolean;
  }[],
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
  sellerCompareLoading: false,
};

export interface ChatPage {
  data: typeof initialData;
  _alive: boolean;
  _generation: number;
  _matchesRead?: object;
  _directRead?: object;
  _uploadFiles?: UploadFile[];
  setData(patch: Partial<Record<keyof typeof initialData, unknown>>): void;
  update(thread: Thread): void;
  close(): void;
  editIntake(): void;
  attach(photosOnly?: boolean | WechatMiniprogram.BaseEvent): Promise<void>;
  uploadFiles(): Promise<void>;
  billingTarget(kind: BillingTargetKind, id: string): MatchCard | DirectConnectCard | undefined;
  loadMatches(assistantId?: string, generation?: number): Promise<void>;
  loadBillingStatus(assistantId?: string, generation?: number): Promise<void>;
  loadDirectConnect(assistantId?: string, generation?: number): Promise<void>;
}
