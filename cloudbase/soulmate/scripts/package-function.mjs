import { execFileSync } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

await import("./build-function.mjs");
const root = new URL("../.build/function/", import.meta.url),
  archive = new URL("../.build/soulmate-agent.zip", import.meta.url);
execFileSync(
  "npm",
  [
    "ci",
    "--ignore-scripts",
    "--omit=dev",
    "--workspaces=false",
    "--registry=https://registry.npmjs.org",
  ],
  { cwd: fileURLToPath(root), stdio: "inherit" },
);
await rm(archive, { force: true });
execFileSync("zip", ["-qr", fileURLToPath(archive), "."], {
  cwd: fileURLToPath(root),
  stdio: "inherit",
});
console.log(JSON.stringify({ file: fileURLToPath(archive), bytes: (await stat(archive)).size }));
