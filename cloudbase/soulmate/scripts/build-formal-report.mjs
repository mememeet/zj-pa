import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../evidence/2026-12-07-formal/", import.meta.url);
const read = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));
const steps = await read("steps.json"),
  audit = await read("audit.json"),
  verification = await read("verification.json");
const languageReview = await read("language-review.json");
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const roleNames = { buyer: "买家", seller: "卖家", broker: "经纪人", ops: "联调运营" };
const images = new Map();
const manifest = [];
for (const s of steps) {
  const data = await readFile(new URL(s.image, root));
  images.set(s.image, `data:image/png;base64,${data.toString("base64")}`);
  manifest.push({
    file: s.image,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  });
}
await writeFile(new URL("screenshot-manifest.json", root), JSON.stringify(manifest, null, 2));
const time = (t) =>
  new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "short",
    timeStyle: "medium",
    hour12: false,
  }).format(new Date(t));
const cards = steps
  .map(
    (s) =>
      `<article class="step ${s.exception ? "exception" : ""}" data-role="${s.role}" data-search="${esc(`${s.title} ${s.outcome}`)}" id="step-${s.index}"><div class="step-head"><span class="number">${String(s.index).padStart(3, "0")}</span><span class="badge">${roleNames[s.role]}</span>${s.exception ? "<span class=issue>失败或恢复过程</span>" : ""}<time>${time(s.time)}</time></div><h3>${esc(s.title)}</h3><p>${esc(s.outcome)}</p><button class="shot" data-index="${s.index}" aria-label="放大第${s.index}步截图"><img loading="lazy" src="${images.get(s.image)}" alt="${esc(s.title)}，${roleNames[s.role]}实际页面截图"></button></article>`,
  )
  .join("");
const checks = verification.checks
  .map(
    (x) =>
      `<tr><td>${esc(x.label)}</td><td><span class="pass">${esc(x.result)}</span></td><td>${esc(x.evidence)}</td></tr>`,
  )
  .join("");
const fixes = verification.fixes
  .map((x) => `<li><b>${esc(x.issue)}</b><p>${esc(x.resolution)}</p></li>`)
  .join("");
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>安家正式模型与三方交易验收报告</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f8;color:#17191e;font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}header{background:#fff;padding:64px max(24px,calc((100vw - 1240px)/2));border-bottom:1px solid #e3e5eb}.eyebrow{font-size:13px;letter-spacing:.12em;color:#606b89}h1{font-size:clamp(28px,4vw,46px);line-height:1.25;margin:16px 0}h2{font-size:25px;margin:0 0 18px}h3{font-size:18px;margin:14px 0 6px}p{margin:8px 0;color:#525b6b}.lead{max-width:900px;font-size:17px}.stats{display:flex;flex-wrap:wrap;gap:14px;margin-top:26px}.stat{background:#e9edff;border-radius:14px;padding:15px 22px;min-width:160px}.stat b{display:block;font-size:26px;color:#17191e}.stat span{color:#5b6581;font-size:13px}main{max-width:1288px;margin:auto;padding:28px 24px}section.panel{background:#fff;padding:28px;border:1px solid #e3e5eb;border-radius:18px;margin-bottom:24px}.route{display:flex;flex-wrap:wrap;gap:8px}.route a{color:#313e65;padding:8px 12px;border:1px solid #d5dcf5;border-radius:10px;text-decoration:none}.scope{background:#f4f6fc;border-left:4px solid #cfd7ff;padding:14px 18px;margin-top:20px}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:13px 10px;border-bottom:1px solid #e8ebf0;vertical-align:top}th{color:#6b7386;font-size:13px}.pass{color:#176841;white-space:nowrap}.filters{position:sticky;top:0;z-index:2;padding:14px;background:#f5f6f8ed;backdrop-filter:blur(12px);display:flex;gap:12px;align-items:center;flex-wrap:wrap}input,select{font:inherit;padding:9px 12px;border:1px solid #dce1eb;border-radius:10px;background:white}input{min-width:230px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.step{background:white;border:1px solid #dfe4ef;border-radius:16px;padding:20px;scroll-margin-top:95px}.step-head{display:flex;gap:8px;align-items:center;font-size:12px;flex-wrap:wrap}.number{font-variant-numeric:tabular-nums;font-weight:700;color:#737e99}.badge{padding:2px 9px;border-radius:7px;background:#e9edff;color:#394e7a}time{margin-left:auto;color:#7c8493}.step p{font-size:14px;min-height:48px}.shot{padding:0;margin-top:12px;width:100%;background:#f8f9fb;border:1px solid #edf0f6;border-radius:10px;overflow:hidden;cursor:zoom-in}.shot img{display:block;width:100%;height:auto}.issue{color:#9b5b16}.exception{border-color:#e6caa5}.hidden{display:none!important}li p{margin:4px 0 16px}footer{padding:30px 0;color:#707889}dialog{border:0;border-radius:12px;padding:14px;width:min(1500px,96vw);height:96vh;background:#fff}dialog::backdrop{background:#141822cc}dialog img{display:block;width:100%;height:calc(100% - 48px);object-fit:contain}dialog nav{display:flex;gap:12px;justify-content:space-between}dialog button{padding:8px 16px;border:0;border-radius:8px;cursor:pointer}pre{white-space:pre-wrap;word-break:break-word;font:12px/1.6 monospace;background:#f4f6fa;padding:16px;max-height:460px;overflow:auto}@media(max-width:760px){header{padding:34px 22px}.grid{grid-template-columns:1fr}main{padding:18px 12px}section.panel{padding:20px}.stat{min-width:130px}td,th{padding:9px 6px;font-size:13px}}@media print{.filters,dialog{display:none}.grid{display:block}.step{break-inside:avoid;margin-bottom:20px}.step img{max-height:750px;object-fit:contain}header{padding:24px}section.panel{break-inside:avoid}body{background:white}}
</style><header><div class="eyebrow">SOULMATE / 正式模型 · 云端工具 · 三方交易</div><h1>安家完整流程验收报告</h1><p class="lead">真实 CloudBase 服务与 hy4-flash 原生工具调用，买家、经纪人、卖家按各自账号完成同一件事项。这里保留实际页面、失败证据、修复后的复验和最终数据回读。</p><div class="stats"><div class="stat"><b>${steps.length}</b><span>逐步截图</span></div><div class="stat"><b>${audit.jobs.length}</b><span>本轮正式模型任务</span></div><div class="stat"><b>${audit.jobs.filter((j) => j.status === "completed").length}</b><span>最终完成的模型任务</span></div><div class="stat"><b>448 万元</b><span>同版测试交易条件</span></div></div><div class="scope">验收性质：本机 Web + 真实云端模型和数据库；房源、身份资料、看房反馈、支付收据及四项交易凭据均为隔离测试数据。没有真实付款、购房、过户或公网发布。</div></header><main><section class="panel"><h2>本轮结果与范围</h2><p>${esc(verification.conclusion)}</p><p>模型：CloudBase AI / hy4-flash。连接上下文 128,000 tokens，思考关闭，每次模型响应输出上限4,096 tokens；使用仓库原有 Pi 引擎和检查点协议，服务端运行于 CloudBase 云函数。</p><div class="route"><a href="#step-1">进入与建助理</a><a href="#step-5">买家需求</a><a href="#step-10">卖家挂牌</a><a href="#step-27">咨询与核实</a><a href="#step-41">双方开通</a><a href="#step-49">经纪授权</a><a href="#step-63">预约与反馈</a><a href="#step-73">条件与办理</a><a href="#step-89">交割与完成</a><a href="#step-100">模型重复复核</a></div></section><section class="panel"><h2>验收证据</h2><table><thead><tr><th>项目</th><th>结果</th><th>依据与边界</th></tr></thead><tbody>${checks}</tbody></table></section><section class="panel"><h2>发现并修复的问题</h2><ol>${fixes}</ol><p>失败截图仍保留在完整时间线中，并单独标记；自动化选择器与日期输入问题也有说明。最终通过不代表整个过程没有遇到失败。</p></section><section class="panel"><h2>仍未覆盖的验收</h2><ul>${verification.boundaries.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p>核验时间：${time(verification.checkedAt)}。本报告自包含全部截图，可离线打开；图片放大后可使用左右方向键逐张检查。</p></section><h2>完整逐步截图</h2><div class="filters"><select id="role"><option value="all">所有角色</option>${Object.entries(
  roleNames,
)
  .map(([v, l]) => `<option value="${v}">${l}</option>`)
  .join(
    "",
  )}</select><input id="search" placeholder="搜索步骤或结果"><label><input type="checkbox" id="exceptions" style="min-width:auto"> 只看失败/恢复过程</label><span id="count">${steps.length} 步</span></div><div class="grid">${cards}</div><section class="panel" style="margin-top:28px"><details><summary>查看当前语言评审与被替代的历史样本</summary><pre>${esc(JSON.stringify(languageReview, null, 2))}</pre></details><details><summary>查看已脱敏的模型与数据库审计摘要</summary><pre>${esc(JSON.stringify(audit, null, 2))}</pre></details><p>截图 SHA-256 清单：screenshot-manifest.json。原始步骤索引：steps.json。云端构建回读：deployed-probe.json。测试与验收说明：verification.json。</p><p>模型协议依据：<a href="https://docs.cloudbase.net/ai/ai-tools/protocol">CloudBase兼容协议</a> · <a href="https://docs.cloudbase.net/ai/available-models">可用模型与思考参数</a>。本报告不包含密钥、账号密码、Cookie、原始模型思考内容或完整私有上下文。</p></section><footer>安家知己 / zj-pa Web · 本机交付，未提交 Git 或公网发布 Web。</footer></main><dialog id="viewer"><nav><button id="prev">← 上一步</button><strong id="caption"></strong><button id="close">关闭</button><button id="next">下一步 →</button></nav><img id="large" alt="实际截图"></dialog><script>
const steps=[...document.querySelectorAll('.step')],role=document.querySelector('#role'),search=document.querySelector('#search'),exceptions=document.querySelector('#exceptions');function filter(){let n=0;for(const x of steps){const shown=(role.value==='all'||x.dataset.role===role.value)&&x.dataset.search.includes(search.value)&&(!exceptions.checked||x.classList.contains('exception'));x.classList.toggle('hidden',!shown);if(shown)n++;}document.querySelector('#count').textContent=n+' / '+steps.length+' 步';}role.onchange=search.oninput=exceptions.onchange=filter;const viewer=document.querySelector('#viewer'),large=document.querySelector('#large');let active=0;function show(i){active=(i+steps.length)%steps.length;large.src=steps[active].querySelector('img').src;document.querySelector('#caption').textContent=steps[active].querySelector('h3').textContent;if(!viewer.open)viewer.showModal();}document.querySelectorAll('.shot').forEach((b,i)=>b.onclick=()=>show(i));document.querySelector('#close').onclick=()=>viewer.close();document.querySelector('#prev').onclick=()=>show(active-1);document.querySelector('#next').onclick=()=>show(active+1);document.addEventListener('keydown',e=>{if(viewer.open&&e.key==='ArrowRight')show(active+1);if(viewer.open&&e.key==='ArrowLeft')show(active-1);});
</script></html>`;
await writeFile(new URL("report.html", root), html);
const md = `# 正式模型与三方交易验收\n\n${verification.conclusion}\n\n- 正式模型：CloudBase AI hy4-flash；128K上下文，关闭思考，4096输出上限。\n- 本轮截图：${steps.length}张；正式模型任务${audit.jobs.length}项，最终完成${audit.jobs.filter((j) => j.status === "completed").length}项。\n- 完整报告：[report.html](report.html)，图片已内嵌，可离线打开。\n- 审计：[audit.json](audit.json)；核验：[verification.json](verification.json)；截图哈希：[screenshot-manifest.json](screenshot-manifest.json)。\n\n## 验证\n\n${verification.checks.map((x) => `- ${x.label}：${x.result}。${x.evidence}`).join("\n")}\n\n## 边界\n\n${verification.boundaries.map((x) => `- ${x}`).join("\n")}\n\n## 截图索引\n\n${steps.map((x) => `${x.index}. [${roleNames[x.role]} · ${x.title}](${x.image}) — ${x.outcome}`).join("\n")}\n`;
await writeFile(new URL("README.md", root), md);
console.log(
  JSON.stringify({
    screenshots: steps.length,
    htmlBytes: Buffer.byteLength(html),
    jobs: audit.jobs.length,
  }),
);
