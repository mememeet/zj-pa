import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const configIndex = process.argv.indexOf("--config");
const configFile =
  configIndex < 0 ? join(root, "config.local.json") : resolve(process.argv[configIndex + 1]);
const config = JSON.parse(await readFile(configFile, "utf8"));
if (!config.env || !config.appId || !config.functionName)
  throw Error("请配置 appId、env 和 functionName。");
const httpAuth = config.transport === "http";
if (httpAuth && !config.accessKey) throw Error("请配置 CloudBase 发布密钥。");
const definitions = {
  __SPEECH_FUNCTION__: JSON.stringify(
    !process.argv.includes("--review") && httpAuth ? config.speechFunction || "" : "",
  ),
  __SOULMATE_ENV__: JSON.stringify(config.env),
  __SOULMATE_FUNCTION__: JSON.stringify(config.functionName),
  __SOULMATE_REPLY_STREAM__: JSON.stringify(config.replyStream === true),
  __SOULMATE_REALTIME__: JSON.stringify(
    config.realtime === true && httpAuth && !process.argv.includes("--review"),
  ),
  __SOULMATE_HTTP_AUTH__: JSON.stringify(httpAuth && !process.argv.includes("--review")),
  __SOULMATE_REGION__: JSON.stringify(config.region || "ap-shanghai"),
  __SOULMATE_ACCESS_KEY__: JSON.stringify(config.accessKey || ""),
};
const reviewIndex = process.argv.indexOf("--review");
const reviewing = reviewIndex >= 0;
const scenario = reviewing ? process.argv[reviewIndex + 1] || "buyer" : "";
const out = join(root, reviewing ? ".review" : ".build"),
  source = join(root, "src");
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "miniprogram"), { recursive: true });
const entries = [];
async function copy(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, item.name),
      name = relative(source, file);
    // Only error notices use the danger palette and both render circle-alert.
    if (/^assets\/icons\/(light|dark)\/danger\/(?!circle-alert\.png$)/.test(name)) continue;
    if (name === "lib/cloud-http.ts") continue;
    if (item.isDirectory()) await copy(file);
    else if (/\.(wxml|wxss|json|png|txt)$/.test(item.name)) {
      const target = join(out, "miniprogram", name);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(file, target);
    } else if (item.name.endsWith(".ts") && !item.name.endsWith(".d.ts")) entries.push(file);
  }
}
await copy(source);
if (config.voicePlugin?.provider && config.voicePlugin?.version) {
  const appFile = join(out, "miniprogram/app.json"),
    app = JSON.parse(await readFile(appFile, "utf8"));
  app.plugins = {
    WechatSI: { provider: config.voicePlugin.provider, version: config.voicePlugin.version },
  };
  await writeFile(appFile, JSON.stringify(app, null, 2));
}

await build({
  entryPoints: entries,
  outdir: join(out, "miniprogram"),
  outbase: source,
  bundle: false,
  platform: "neutral",
  format: "cjs",
  target: "es2020",
  supported: { "dynamic-import": false },
  minify: !reviewing,
  define: definitions,
});
if (httpAuth && !reviewing) {
  const require = createRequire(import.meta.url);
  const sdk = dirname(dirname(require.resolve("@cloudbase/js-sdk")));
  await build({
    entryPoints: [join(source, "lib/cloud-http.ts")],
    outfile: join(out, "miniprogram/pkg-net/cloud-http.js"),
    bundle: true,
    platform: "neutral",
    format: "cjs",
    target: "es2020",
    minify: true,
    alias: { "@cloudbase/js-sdk": join(sdk, "miniprogram_dist/index.js") },
    define: definitions,
  });
} else await rm(join(out, "miniprogram/pkg-net/cloud-http.js"), { force: true });
await build({
  entryPoints: [
    join(source, "lib/markdown.ts"),
    join(source, "lib/mandates.ts"),
    join(source, "lib/seller-home.ts"),
    join(source, "lib/buyer-details.ts"),
    join(source, "lib/credit.ts"),
    join(source, "lib/intake.ts"),
    join(source, "lib/intake-form.ts"),
  ],
  external: [
    "./mandates",
    "./assistant-summary",
    "./detail-case",
    "./detail-values",
    "./intake",
    "./property-cards",
    "./seller-home",
  ],
  outdir: join(out, "miniprogram/lib"),
  bundle: true,
  platform: "neutral",
  format: "cjs",
  target: "es2020",
  minify: true,
});
if (reviewing) {
  let preview = null;
  const source = join(root, "../../cloudbase/soulmate/.build/metro.json");
  if (process.env.METRO_PREVIEW) {
    const { createMetro } = createRequire(import.meta.url)(
      "../../../cloudbase/soulmate/functions/soulmate/metro.js",
    );
    const graph = createMetro(JSON.parse(await readFile(source, "utf8")));
    const [target, ...stations] = process.env.METRO_PREVIEW.split(",");
    preview = { stations, target, plan: graph.plan(stations, target), map: graph.plan(stations) };
  }
  await build({
    entryPoints: [join(root, "review/transport.ts")],
    outfile: join(out, "miniprogram/lib/transport.js"),
    bundle: true,
    platform: "neutral",
    format: "cjs",
    target: "es2020",
    define: {
      __REVIEW_SCENARIO__: JSON.stringify(scenario),
      __METRO_PREVIEW__: JSON.stringify(preview),
    },
  });
}
// WeChat cannot resolve workspace packages on a device. Type checking and
// bundled node tests do not detect a missing entry in the list above.
const built = join(out, "miniprogram");
for (const file of await readdir(built, { recursive: true })) {
  if (!file.endsWith(".js")) continue;
  const js = await readFile(join(built, file), "utf8");
  if (/require\(["']@rakazo\//.test(js))
    throw Error("小程序仍引用未打包的工作区依赖，请补齐打包入口 " + file);
}

await writeFile(
  join(out, "project.config.json"),
  JSON.stringify(
    {
      appid: config.appId,
      projectname: reviewing ? "Soulmate本地验收" : "Soulmate",
      compileType: "miniprogram",
      miniprogramRoot: "miniprogram/",
      setting: { es6: true, minified: true, urlCheck: true, useCompilerPlugins: false },
      packOptions: {
        // Success feedback uses deep or muted icons. Keep the unused variants out of the main package.
        ignore: ["light", "dark"].map((theme) => ({
          type: "folder",
          value: `assets/icons/${theme}/success`,
        })),
      },
    },
    null,
    2,
  ),
);
console.log(`微信开发者工具导入目录：${out}`);
