import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let proxy = process.env.HTTPS_PROXY;
try {
  proxy ||= JSON.parse(
    await readFile(
      join(homedir(), "Library/Application Support/AnjiaSoulmate/workbench.json"),
      "utf8",
    ),
  ).proxy;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (proxy && (process.env.NODE_USE_ENV_PROXY !== "1" || !process.env.HTTPS_PROXY)) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    stdio: "inherit",
    env: {
      ...process.env,
      HTTPS_PROXY: proxy,
      HTTP_PROXY: process.env.HTTP_PROXY || proxy,
      NODE_USE_ENV_PROXY: "1",
      NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(","),
    },
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
  process.exit(code);
}
const root = fileURLToPath(new URL("../../../", import.meta.url));
for (const script of ["build-function.mjs", "build-local-runtime.mjs"])
  execFileSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], {
    cwd: root,
    stdio: "inherit",
  });
const { startBridge } = await import("../local/bridge.mjs");
const bridge = await startBridge();
process.env.SOULMATE_LOCAL_RUNTIME = "1";
const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
process.chdir(fileURLToPath(new URL("../../../apps/web/", import.meta.url)));
const { createServer } = await import(require.resolve("vite"));
const web = await createServer({
  root: fileURLToPath(new URL("../../../apps/web/", import.meta.url)),
  server: { host: "127.0.0.1", port: 19728, strictPort: true },
});
try {
  await web.listen();
} catch (error) {
  bridge.close();
  throw error;
}
console.log(
  `知己工作台：http://127.0.0.1:19728/soulmate/\n本机 Codex：${bridge.model}\n业务数据：CloudBase`,
);
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  bridge.close();
  await web.close();
  process.exitCode = 0;
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
