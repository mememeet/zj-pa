import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve("cloudbase/soulmate/evidence/2026-12-09-ui");
const result = JSON.parse(await readFile(resolve(root, "verification.json"), "utf8"));
const pairs = [
  ["home", "智能体地图"],
  ["roles", "创建助理"],
  ["return", "回访摘要"],
  ["chat", "对话"],
  ["sidebar", "助理侧栏"],
  ["my", "我的"],
];
const names = {
  memories: "记忆",
  connections: "模型连接",
  appearance: "外观",
  notifications: "通知",
  assets: "素材空态",
  properties: "筛选房源",
  listing: "房源详情",
  compare: "横向对比",
  mortgage: "月供试算",
  case: "事项详情",
  share: "分享预览",
  proposal: "建议确认",
  success: "成功反馈",
  "save-error": "保存失败与草稿",
  loading: "冷启动加载",
  "warm-error": "缓存对话刷新失败",
  "load-error": "加载失败",
  dark: "深色对话",
  "dark-my": "深色面板",
  markdown: "Markdown",
  "sheet-drag": "拖动面板",
  keyboard: "键盘布局",
  attachment: "文件附件",
  seller: "卖家房屋",
  "seller-form": "卖家提交",
  "seller-case": "卖家事项",
  broker: "经纪服务",
  "broker-form": "经纪人确认",
  "broker-application": "经纪人申请",
  "broker-pending": "待审核",
  completed: "完成只读",
  empty: "空账号进入",
  "map-drag": "地图拖动",
};
const files = (await readdir(root)).filter(
  (f) => f.endsWith(".png") && !f.startsWith("web-") && !pairs.some(([key]) => f === `${key}.png`),
);
const figure = (file, label) =>
  `<figure><a href="${file}"><img loading="lazy" src="${file}" alt="${label}"></a><figcaption>${label}</figcaption></figure>`;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>知己 · Web 与小程序体验验收</title><style>body{font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#13131b;margin:0;background:#f4f5f7}main{max-width:1240px;margin:auto;padding:40px 24px}h1{font-size:30px}h2{font-size:22px;margin-top:50px}p{color:#656b79}section{background:white;border:1px solid #e9eaf0;border-radius:24px;padding:24px;margin:24px 0}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;max-width:780px;margin:auto}.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:24px}figure{margin:0;text-align:center}img{width:100%;max-width:300px;height:auto;vertical-align:top;border:1px solid #e9eaf0;border-radius:20px}figcaption{padding:14px;font-weight:600}li{margin-bottom:8px}a{color:#263a76}@media(max-width:600px){main{padding:20px 12px}section{padding:16px}.pair{gap:12px}.gallery{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}figcaption{font-size:12px;padding:8px}}</style><main><h1>知己 · Web 与小程序体验验收</h1><p>2026-12-09 · 相同本地合成数据 · 微信开发者工具 393×852，Web 内容视口 393×754</p><section><p>${result.checks.length} 组主流程，${result.finalChecks?.length || 0} 组最终复核；${result.exceptions.length} 个主流程运行异常。生产构建不包含本地模拟服务。</p><p>小程序为系统状态栏、胶囊和底部安全区保留原生空间；详情工具栏避开微信胶囊。点击图片查看原图。</p><p>Kimi 抵扣保持关闭。截图与交互检查不代表真实模型、云端写入、素材合法域名、实体设备或发布验收。</p><a href="verification.json">查看机器验证结果</a> · <a href="README.md">查看实施说明</a></section>${pairs.map(([key, label]) => `<section><h2>${label}</h2><div class="pair">${figure(`web-${key}.png`, "现有 Web")}${figure(`${key}.png`, "微信小程序")}</div></section>`).join("")}<h2>操作与反馈状态</h2><div class="gallery">${files.map((file) => figure(file, names[file.slice(0, -4)] || file.slice(0, -4))).join("")}</div><section><h2>检查范围</h2><ul>${[...result.checks, ...(result.finalChecks || [])].map((label) => `<li>${label}</li>`).join("")}</ul></section></main></html>`;
await writeFile(resolve(root, "index.html"), html);
console.log(`Report: ${root}/index.html`);
