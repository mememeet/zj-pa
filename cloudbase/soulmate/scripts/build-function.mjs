import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("../", import.meta.url),
  out = new URL(".build/function/", root);
await mkdir(out, { recursive: true });
const diagram = new URL(".build/metro.json", root);
const packaged = new URL("metro.json", out);
if ((await readdir(new URL(".build/", root))).includes("metro.json"))
  await copyFile(diagram, packaged);
else await rm(packaged, { force: true });
const source = new URL("functions/soulmate/", root);
const files = (await readdir(source)).filter((name) => !name.includes(".test."));
// A warm build must not ship obsolete modules from a previous release.
for (const name of await readdir(out))
  if (/\.(js|ts)$/.test(name) && !files.includes(name)) await rm(new URL(name, out));
for (const name of files.filter((file) => file.endsWith(".prompt.ts")))
  await build({
    entryPoints: [fileURLToPath(new URL(name, source))],
    outfile: fileURLToPath(new URL(name, out)),
    bundle: false,
    platform: "node",
    format: "cjs",
    target: "node22",
  });
for (const name of files)
  if (name.endsWith(".js") || ["package.json", "package-lock.json"].includes(name))
    await copyFile(new URL(name, source), new URL(name, out));
await build({
  entryPoints: [fileURLToPath(new URL("runtime-entry.ts", root))],
  outfile: fileURLToPath(new URL("agent-runtime.mjs", out)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: true,
  logLevel: "warning",
  banner: {
    js: 'import {createRequire as makeRequire} from "node:module";const require=makeRequire(import.meta.url);',
  },
});
if (process.argv.includes("--http")) {
  await copyFile(new URL("functions/soulmate/scf_bootstrap", root), new URL("scf_bootstrap", out));
} else {
  await rm(new URL("scf_bootstrap", out), { force: true });
}
const modules = {};
for (const name of await readdir(out))
  if (name === "metro.json" || /\.(mjs|js|ts)$/.test(name))
    modules[name] = createHash("sha256")
      .update(await readFile(new URL(name, out)))
      .digest("hex");
await writeFile(
  new URL("build-info.json", out),
  JSON.stringify({
    runtime: "pi-agent-core",
    node: "22.21",
    builtAt: new Date().toISOString(),
    modules,
  }),
);
console.log(fileURLToPath(out));
