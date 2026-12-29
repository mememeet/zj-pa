import type { Role } from "@rakazo/contracts/soulmate-client";
import { districtsForCity } from "../regions";

const KNOWN_CITIES = [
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
  "青岛",
  "无锡",
  "佛山",
  "东莞",
  "郑州",
  "济南",
  "福州",
  "沈阳",
  "大连",
  "昆明",
  "珠海",
  "常州",
  "温州",
  "嘉兴",
  "南通",
];

const ROOM_WORDS: Record<string, string> = {
  "1": "一",
  "2": "两",
  "3": "三",
  "4": "四",
  "5": "五",
  一: "一",
  二: "两",
  两: "两",
  三: "三",
  四: "四",
  五: "五",
};

const ORIENTATIONS = ["南北通透", "东南", "西南", "东西向", "朝南", "朝东", "朝西", "朝北"];
const DECORATIONS = ["豪装", "精装", "简装", "毛坯"];

export type VoiceIntakePatch = {
  fields: Record<string, string>;
  hasOptional: boolean;
  count: number;
};

/**
 * Extract structured buyer/seller/broker intake fields from a spoken Chinese transcript
 * so users can speak once to prefill the form and confirm before submitting.
 */
export function parseVoiceToIntake(
  role: Role,
  transcript: string,
  current: Record<string, string> = {},
): VoiceIntakePatch {
  const text = String(transcript || "").trim();
  if (!text) return { fields: {}, hasOptional: false, count: 0 };
  const fields: Record<string, string> = {};
  let hasOptional = false;

  // 1. City & district
  const matchedCity = KNOWN_CITIES.find((c) => text.includes(c));
  const activeCity = matchedCity || current.city || "";
  if (matchedCity) fields.city = matchedCity;
  if (activeCity) {
    const districts = districtsForCity(activeCity).filter((d) => d && d !== "全部区域");
    const matchedDistrict = districts.find(
      (d) =>
        text.includes(d) || (d.length >= 3 && text.includes(d.replace(/(?:新区|[区县市])$/, ""))),
    );
    if (matchedDistrict) fields.area = matchedDistrict;
  }

  // 2. Rooms / layout
  const fullLayout = text.match(/([一二两三四五1-5])[房室居]([一二两三1-3]厅)?([一二两三1-3]卫)?/u);
  if (fullLayout) {
    const r = ROOM_WORDS[fullLayout[1]] || fullLayout[1];
    if (role === "seller") {
      const hall = fullLayout[2] ? fullLayout[2].replace(/^2/, "两").replace(/^1/, "一") : "一厅";
      const bath = fullLayout[3] ? fullLayout[3].replace(/^2/, "两").replace(/^1/, "一") : "";
      fields.rooms = `${r}房${hall}${bath}`;
    } else {
      fields.rooms = r === "五" ? "五房及以上" : `${r}房`;
    }
  }

  // 3. Area size (sqm)
  const sizeRange = text.match(
    /(\d{2,4}(?:\.\d+)?)\s*(?:到|至|-|~|～)\s*(\d{2,4}(?:\.\d+)?)\s*(?:平(?:方米|米)?|㎡|m²)/iu,
  );
  const sizeSingle = text.match(
    /(\d{2,4}(?:\.\d+)?)\s*(?:平(?:方米|米)?|㎡|m²)(左右|以上|以内)?/iu,
  );
  if (sizeRange) {
    fields.size = `${sizeRange[1]}-${sizeRange[2]}平`;
  } else if (sizeSingle) {
    fields.size = `${sizeSingle[1]}平${role === "buyer" && sizeSingle[2] ? sizeSingle[2] : ""}`;
  }

  if (role === "buyer") {
    // Property kind
    if (/新房/.test(text) && !/二手房/.test(text)) fields.kind = "新房";
    else if (/二手房/.test(text) && !/新房/.test(text)) fields.kind = "二手房";

    // Budget
    const budgetRange = text.match(
      /(\d{2,5}(?:\.\d+)?)\s*(?:到|至|-|~|～)\s*(\d{2,5}(?:\.\d+)?)\s*万/u,
    );
    const budgetSingle = text.match(
      /(?:预算|总价|价格)?\s*(\d{2,5}(?:\.\d+)?)\s*万元?(左右|以内|以下|以上|封顶)?/u,
    );
    if (budgetRange) {
      fields.budget = `${budgetRange[1]}-${budgetRange[2]}万`;
    } else if (budgetSingle) {
      fields.budget = `${budgetSingle[1]}万${budgetSingle[2] || "左右"}`;
    }

    // Commute / metro
    const metro = text.match(/(?:离|近|步行)?(?:地铁|公交|\d+号线)[^，,。；;]{0,16}/u);
    if (metro) fields.commute = metro[0].trim();

    // Optional preferences
    if (/学区|小学|中学|学校/.test(text)) {
      const m = text.match(/[^，,。；;]*(?:学区|小学|中学|学校)[^，,。；;]*/u);
      if (m) {
        fields.school = m[0].trim().slice(0, 40);
        hasOptional = true;
      }
    }
    const orient = ORIENTATIONS.find((o) => text.includes(o));
    if (orient) {
      fields.preferences = orient;
      hasOptional = true;
    }
  } else if (role === "seller") {
    // Asking & net price
    const asking = text.match(
      /(?:挂牌价?|对外报价?|报价)\s*(?:是|为)?\s*(\d{2,6}(?:\.\d+)?)\s*万?/u,
    );
    const net = text.match(
      /(?:到手价?|净到手|底价|心理价位?)\s*(?:是|为)?\s*(\d{2,6}(?:\.\d+)?)\s*万?/u,
    );
    if (asking) fields.askingWan = asking[1];
    if (net) fields.netWan = net[1];
    // Bare spoken prices like "卖 450 万" stay out of public askingWan until the seller
    // explicitly clarifies whether it is an asking price or desired net proceeds (S1).
    if (!asking && !net) {
      const barePrice = text.match(
        /(?:卖|售价|总价|价格)\s*(?:是|为)?\s*(\d{2,6}(?:\.\d+)?)\s*万/u,
      );
      if (barePrice) fields.unclassifiedWan = barePrice[1];
    }

    // Floor
    const floorFull = text.match(/(\d{1,2}\s*[楼层])\s*[/／,，]?\s*(?:共\s*\d{1,2}\s*[楼层])/u);
    const floorSingle = text.match(/(\d{1,2}\s*[楼层]|高区|中区|低区|顶楼|一楼)/u);
    if (floorFull) fields.floor = floorFull[0].replace(/\s+/g, "");
    else if (floorSingle) fields.floor = floorSingle[1].replace(/\s+/g, "");

    // Community / address
    const comm = text.match(
      /(?:小区(?:叫|是|在)?|住在|位于|在)([\u4e00-\u9fffA-Za-z0-9]{2,18}(?:小区|花园|苑|公馆|府|城|湾|邸|雅境|名筑|家园|新村|公寓|广场|雅苑|华庭|世家|里|轩))/u,
    );
    if (comm) fields.community = comm[1];

    // Optional orientation / decoration / transport
    const orient = ORIENTATIONS.find((o) => text.includes(o));
    if (orient) {
      fields.orientation = orient;
      hasOptional = true;
    }
    const deco = DECORATIONS.find((d) => text.includes(d));
    if (deco) {
      fields.decoration = deco;
      hasOptional = true;
    }
    const metro = text.match(/(?:步行|离|近)?(?:地铁|\d+号线)[^，,。；;]{0,16}/u);
    if (metro) {
      fields.transport = metro[0].trim();
      hasOptional = true;
    }
  } else if (role === "broker") {
    const nameMatch = text.match(/(?:我叫|姓名(?:是|为)?)\s*([\u4e00-\u9fff]{2,4})/u);
    if (nameMatch) fields.name = nameMatch[1];
    const orgMatch = text.match(
      /(?:公司|机构|门店)(?:是|为|叫)?\s*([\u4e00-\u9fffA-Za-z0-9]{2,24})/u,
    );
    if (orgMatch) fields.organization = orgMatch[1];
  }

  return { fields, hasOptional, count: Object.keys(fields).length };
}
