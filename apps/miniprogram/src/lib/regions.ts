export const CITY_DISTRICTS: Record<string, string[]> = {
  上海: [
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
  北京: [
    "全部区域",
    "朝阳区",
    "海淀区",
    "东城区",
    "西城区",
    "丰台区",
    "通州区",
    "昌平区",
    "大兴区",
    "顺义区",
    "石景山区",
    "房山区",
    "门头沟区",
  ],
  深圳: [
    "全部区域",
    "南山区",
    "福田区",
    "宝安区",
    "龙华区",
    "龙岗区",
    "罗湖区",
    "光明区",
    "盐田区",
    "坪山区",
  ],
  广州: [
    "全部区域",
    "天河区",
    "越秀区",
    "海珠区",
    "番禺区",
    "白云区",
    "黄埔区",
    "荔湾区",
    "南沙区",
    "增城区",
    "花都区",
  ],
  杭州: [
    "全部区域",
    "西湖区",
    "滨江区",
    "上城区",
    "拱墅区",
    "余杭区",
    "萧山区",
    "钱塘区",
    "临平区",
    "富阳区",
  ],
  南京: [
    "全部区域",
    "鼓楼区",
    "建邺区",
    "玄武区",
    "秦淮区",
    "江宁区",
    "浦口区",
    "栖霞区",
    "雨花台区",
  ],
  苏州: ["全部区域", "工业园区", "姑苏区", "高新区", "吴中区", "相城区", "吴江区", "昆山市"],
  成都: [
    "全部区域",
    "高新区",
    "锦江区",
    "武侯区",
    "青羊区",
    "成华区",
    "金牛区",
    "天府新区",
    "双流区",
    "龙泉驿区",
  ],
  武汉: [
    "全部区域",
    "武昌区",
    "江汉区",
    "江岸区",
    "洪山区",
    "东湖高新区",
    "汉阳区",
    "硚口区",
    "江夏区",
  ],
  厦门: ["全部区域", "思明区", "湖里区", "集美区", "海沧区", "同安区", "翔安区"],
  重庆: ["全部区域", "渝北区", "江北区", "渝中区", "南岸区", "沙坪坝区", "九龙坡区", "两江新区"],
  天津: ["全部区域", "和平区", "南开区", "河西区", "河东区", "河北区", "红桥区", "滨海新区"],
  西安: ["全部区域", "高新区", "雁塔区", "曲江新区", "碑林区", "莲湖区", "未央区", "长安区"],
  长沙: ["全部区域", "岳麓区", "雨花区", "天心区", "开福区", "芙蓉区", "望城区"],
  宁波: ["全部区域", "鄞州区", "海曙区", "江北区", "北仑区", "镇海区"],
  合肥: ["全部区域", "政务区", "滨湖新区", "蜀山区", "包河区", "庐阳区", "高新区"],
};

export const HOT_CITIES = Object.keys(CITY_DISTRICTS);

export const BUDGET_OPTIONS = [
  "不限",
  "200万以内",
  "200-300万",
  "300-500万",
  "500-800万",
  "800-1000万",
  "1000-1500万",
  "1500万以上",
];

export const SIZE_OPTIONS = [
  "不限",
  "50平以内",
  "50-70平",
  "70-90平",
  "90-120平",
  "120-150平",
  "150平以上",
];

export const ROOMS_OPTIONS = ["不限", "一房", "两房", "三房", "四房", "五房及以上"];

export const ORIENTATION_OPTIONS = [
  "南北通透",
  "朝南",
  "东南",
  "西南",
  "东西向",
  "朝东",
  "朝西",
  "朝北",
];

export const DECORATION_OPTIONS = ["毛坯", "简装", "精装", "豪装"];

export const YEARS_OPTIONS = Array.from({ length: 30 }, (_, i) => `${i + 1}`);

export function normalizeCityName(raw: string) {
  return String(raw || "")
    .trim()
    .replace(/市$/, "");
}

export function districtsForCity(city: string) {
  const clean = normalizeCityName(city);
  return CITY_DISTRICTS[clean] || ["全部区域"];
}

export function cityAreaMultiPicker(city = "", area = "") {
  const cleanCity = normalizeCityName(city);
  const cityIndex = Math.max(0, HOT_CITIES.indexOf(cleanCity));
  const selectedCity = HOT_CITIES[cityIndex] || HOT_CITIES[0];
  const districts = districtsForCity(selectedCity);
  const areaIndex = Math.max(0, districts.indexOf(area.trim()));
  return {
    range: [HOT_CITIES, districts] as [string[], string[]],
    value: [cityIndex, areaIndex] as [number, number],
  };
}

export function normalizeRegionPicker(region: string[]) {
  const [province = "", city = "", district = ""] = region;
  const direct = ["北京市", "上海市", "天津市", "重庆市"];
  const normalizedCity = direct.includes(province)
    ? normalizeCityName(province)
    : normalizeCityName(city === "市辖区" || city === "县" ? province : city || province);
  const normalizedArea = district && district !== "全部" ? district.trim() : "";
  return { city: normalizedCity, area: normalizedArea };
}

export function isValidMainlandPhone(phone: string) {
  return /^1[3-9]\d{9}$/.test(phone.trim());
}
