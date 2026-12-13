// Short forms accepted without inference, never a restriction on supported locations.
// Match both levels so a standalone place name cannot silently change the city.
const districts = {
  上海: "黄浦 徐汇 长宁 静安 普陀 虹口 杨浦 闵行 宝山 嘉定 浦东 浦东新区 金山 松江 青浦 奉贤 崇明",
  北京: "东城 西城 朝阳 海淀 丰台 石景山 通州 顺义 昌平 大兴 房山 门头沟 平谷 怀柔 密云 延庆",
  广州: "越秀 海珠 荔湾 天河 白云 黄埔 番禺 花都 南沙 从化 增城",
  深圳: "福田 罗湖 南山 盐田 宝安 龙岗 龙华 坪山 光明 大鹏",
  杭州: "上城 拱墅 西湖 滨江 萧山 余杭 临平 钱塘 富阳 临安",
};
const blocks = {
  上海浦东: "张江 金桥 陆家嘴 花木 北蔡 三林 唐镇 川沙 周浦 康桥 祝桥",
  上海奉贤: "南桥 奉城 四团 柘林 庄行 金汇 青村 海湾 西渡 奉浦",
  上海宝山: "顾村 大场 罗店 淞南 高境 杨行 月浦 罗泾 庙行 友谊路",
  上海闵行: "莘庄 七宝 浦江 梅陇 虹桥 颛桥 吴泾 华漕 马桥",
  上海嘉定: "安亭 南翔 江桥 马陆 徐行 华亭 外冈",
  上海松江: "九亭 泗泾 新桥 佘山 车墩 洞泾 小昆山",
};
function locationPrefix(text) {
  const city = text.slice(0, 2);
  if (!Object.hasOwn(districts, city)) return null;
  const tail = text.slice(2).replace(/^市/, "");
  if (!tail) return { city };
  const area = tail.replace(/区$/, "");
  if (districts[city].split(" ").includes(tail)) return { city, area: tail };
  if (districts[city].split(" ").includes(area)) return { city, area };
  return null;
}
function knownBlock(old, text) {
  return blocks[(old.city || "") + (old.area || "").replace(/区$/, "")]?.split(" ").includes(text);
}
module.exports = { locationPrefix, knownBlock, districts, blocks };
