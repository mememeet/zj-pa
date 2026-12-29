import { watch } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const configIndex = process.argv.indexOf("--config");
const configFile =
  configIndex < 0 ? join(root, "config.local.json") : resolve(process.argv[configIndex + 1]);
const reviewIndex = process.argv.indexOf("--review");
const reviewing = reviewIndex >= 0;
const watching = process.argv.includes("--watch");
const scenario = reviewing ? process.argv[reviewIndex + 1] || "buyer" : "";
const out = join(root, reviewing ? ".review" : ".build"),
  source = join(root, "src");

async function writeIfChanged(file, content) {
  try {
    const current = await readFile(file);
    const next = Buffer.isBuffer(content) ? content : Buffer.from(content);
    if (Buffer.compare(current, next) === 0) return false;
  } catch {}
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return true;
}

async function syncDir(fromDir, toDir) {
  await mkdir(toDir, { recursive: true });
  const expectedFiles = new Set();
  const expectedDirs = new Set();
  let changed = 0;

  async function walkCopy(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const srcPath = join(dir, item.name);
      const rel = relative(fromDir, srcPath);
      const dstPath = join(toDir, rel);
      if (item.isDirectory()) {
        expectedDirs.add(rel);
        await mkdir(dstPath, { recursive: true });
        await walkCopy(srcPath);
      } else {
        expectedFiles.add(rel);
        const buf = await readFile(srcPath);
        if (await writeIfChanged(dstPath, buf)) changed += 1;
      }
    }
  }
  await walkCopy(fromDir);

  async function walkPrune(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const dstPath = join(dir, item.name);
      const rel = relative(toDir, dstPath);
      if (item.isDirectory()) {
        await walkPrune(dstPath);
        if (!expectedDirs.has(rel)) {
          await rmdir(dstPath).catch(() => {});
        }
      } else if (!expectedFiles.has(rel)) {
        await rm(dstPath, { force: true });
        changed += 1;
      }
    }
  }
  await walkPrune(toDir);
  return changed;
}

async function buildOnce() {
  const config = JSON.parse(await readFile(configFile, "utf8"));
  if (!config.env || !config.appId || !config.functionName)
    throw Error("请配置 appId、env 和 functionName。");
  const httpAuth = config.transport === "http";
  if (httpAuth && !config.accessKey) throw Error("请配置 CloudBase 发布密钥。");
  const definitions = {
    __SPEECH_FUNCTION__: JSON.stringify(!reviewing && httpAuth ? config.speechFunction || "" : ""),
    __SOULMATE_ENV__: JSON.stringify(config.env),
    __SOULMATE_FUNCTION__: JSON.stringify(config.functionName),
    __SOULMATE_REPLY_STREAM__: JSON.stringify(config.replyStream === true),
    __SOULMATE_REALTIME__: JSON.stringify(config.realtime !== false && httpAuth && !reviewing),
    __SOULMATE_HTTP_AUTH__: JSON.stringify(httpAuth && !reviewing),
    __SOULMATE_REGION__: JSON.stringify(config.region || "ap-shanghai"),
    __SOULMATE_ACCESS_KEY__: JSON.stringify(config.accessKey || ""),
  };

  const stage = await mkdtemp(join(tmpdir(), "soulmate-mini-"));
  try {
    const stageBuilt = join(stage, "miniprogram");
    await mkdir(stageBuilt, { recursive: true });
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
          const target = join(stageBuilt, name);
          await mkdir(dirname(target), { recursive: true });
          await copyFile(file, target);
        } else if (item.name.endsWith(".ts") && !item.name.endsWith(".d.ts")) entries.push(file);
      }
    }
    await copy(source);
    if (config.voicePlugin?.provider && config.voicePlugin?.version) {
      const appFile = join(stageBuilt, "app.json"),
        app = JSON.parse(await readFile(appFile, "utf8"));
      app.plugins = {
        WechatSI: { provider: config.voicePlugin.provider, version: config.voicePlugin.version },
      };
      await writeFile(appFile, JSON.stringify(app, null, 2));
    }

    await build({
      entryPoints: entries,
      outdir: stageBuilt,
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
        outfile: join(stageBuilt, "pkg-net/cloud-http.js"),
        bundle: true,
        platform: "neutral",
        format: "cjs",
        target: "es2020",
        minify: true,
        alias: { "@cloudbase/js-sdk": join(sdk, "miniprogram_dist/index.js") },
        define: definitions,
      });
    } else await rm(join(stageBuilt, "pkg-net/cloud-http.js"), { force: true });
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
      outdir: join(stageBuilt, "lib"),
      bundle: true,
      platform: "neutral",
      format: "cjs",
      target: "es2020",
      minify: true,
    });
    if (reviewing) {
      let preview = null;
      const metroSource = join(root, "../../cloudbase/soulmate/.build/metro.json");
      if (process.env.METRO_PREVIEW) {
        const { createMetro } = createRequire(import.meta.url)(
          "../../../cloudbase/soulmate/functions/soulmate/metro.js",
        );
        const graph = createMetro(JSON.parse(await readFile(metroSource, "utf8")));
        const [target, ...stations] = process.env.METRO_PREVIEW.split(",");
        preview = {
          stations,
          target,
          plan: graph.plan(stations, target),
          map: graph.plan(stations),
        };
      }
      await build({
        entryPoints: [join(root, "review/transport.ts")],
        outfile: join(stageBuilt, "lib/transport.js"),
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
    for (const file of await readdir(stageBuilt, { recursive: true })) {
      if (!file.endsWith(".js")) continue;
      const fullPath = join(stageBuilt, file);
      if (!(await lstat(fullPath)).isFile()) continue;
      const js = await readFile(fullPath, "utf8");
      if (/require\(["']@rakazo\//.test(js))
        throw Error(`小程序仍引用未打包的工作区依赖，请补齐打包入口 ${file}`);
    }

    const changed = await syncDir(stageBuilt, join(out, "miniprogram"));
    const projectConfig = JSON.stringify(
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
    );
    const configChanged = await writeIfChanged(join(out, "project.config.json"), projectConfig);
    return changed + (configChanged ? 1 : 0);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

await buildOnce();
console.log(`微信开发者工具导入目录：${out}`);

if (watching) {
  let timer = null;
  let running = false;
  let queued = false;

  async function rebuild() {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    const started = Date.now();
    try {
      const changed = await buildOnce();
      const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      console.log(`[${time}] 已同步构建（变更 ${changed} 个文件，${Date.now() - started}ms）`);
    } catch (error) {
      const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      console.error(`[${time}] 构建失败：`, error instanceof Error ? error.message : error);
    } finally {
      running = false;
      if (queued) {
        queued = false;
        rebuild();
      }
    }
  }

  function scheduleRebuild(filename) {
    if (filename && String(filename).endsWith(".DS_Store")) return;
    clearTimeout(timer);
    timer = setTimeout(rebuild, 150);
  }

  watch(source, { recursive: true }, (_event, filename) => scheduleRebuild(filename));
  watch(configFile, () => scheduleRebuild("config.local.json"));
  console.log(`持续监听中：${source} -> ${out}`);
}
