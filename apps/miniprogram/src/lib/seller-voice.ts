import type { SellerDetailKey } from "@rakazo/contracts/soulmate-property";

export const SELLER_VOICE_GUIDE =
  "可以这样说：“我家南北通透、8楼共18层、两梯两户、2022年精装、明厨明卫双阳台、满五唯一无漏水、车位充足、平时周末下午方便看房。”";

const RULES: Array<{ key: SellerDetailKey; test: RegExp }> = [
  { key: "orientation", test: /南北通透|三开间朝南|朝南|朝北|朝东|朝西|东南|西南|东西向|通透/ },
  { key: "floor", test: /\d+\s*楼|共\s*\d+\s*层|[高中低]楼层|顶楼|一楼|洋房|高层/ },
  { key: "elevator", test: /电梯|梯\s*[一二两三四五六1-6]\s*户/ },
  { key: "kitchen", test: /厨房|明厨|燃气|天然气|开放式|U型|L型/ },
  { key: "bathroom", test: /卫生间|明卫|暗卫|干湿分离|双卫|主卫/ },
  { key: "balcony", test: /阳台|露台|封窗|上下水/ },
  { key: "decoration", test: /精装|简装|毛坯|豪装|翻新|装修/ },
  { key: "sunlight", test: /采光|遮挡|阳光|日照|视野/ },
  { key: "noise", test: /安静|噪声|噪音|临街|高架|不临街/ },
  { key: "leakage", test: /漏水|渗水|渗漏|防水|维修/ },
  { key: "communityEnv", test: /小区|绿化|人车分流|花园|环境/ },
  { key: "parking", test: /车位|停车|充电桩/ },
  { key: "propertyFee", test: /物业|保安/ },
  { key: "ownership", test: /满五|满二|唯一|商品房|动迁|产权|红本|抵押|贷款/ },
  { key: "hukouSchool", test: /户口|学区|小学|中学|名额|对口/ },
  { key: "showingTime", test: /看房|约看|周末|工作日|晚上|提前/ },
];

export function parseSellerVoiceText(raw: string): {
  quotes: Partial<Record<SellerDetailKey, string>>;
  summary: string;
} {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (!clean) return { quotes: {}, summary: "" };
  const segments = clean
    .split(/[，,。；;、\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const buckets = new Map<SellerDetailKey, string[]>();
  const matched = new Set<string>();
  for (const seg of segments) {
    let hit = false;
    for (const rule of RULES) {
      if (rule.test.test(seg)) {
        const list = buckets.get(rule.key) || [];
        if (!list.includes(seg)) list.push(seg);
        buckets.set(rule.key, list);
        hit = true;
      }
    }
    if (hit) matched.add(seg);
  }
  const quotes: Partial<Record<SellerDetailKey, string>> = {};
  for (const [key, list] of buckets.entries()) {
    quotes[key] = list.join("，").slice(0, 120);
  }
  const unmatched = segments.filter((s) => !matched.has(s));
  return {
    quotes,
    summary: (unmatched.length ? unmatched : segments).join("、").slice(0, 240),
  };
}
