import { fileURLToPath } from "node:url";
import { build } from "esbuild";

await build({
  entryPoints: [
    fileURLToPath(
      new URL(
        "../../../packages/adapters/src/runtime/codex/codex-local-runtime.ts",
        import.meta.url,
      ),
    ),
  ],
  outfile: fileURLToPath(new URL("../.build/codex-local-runtime.mjs", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  banner: {
    js: 'import {createRequire as makeRequire} from "node:module";const require=makeRequire(import.meta.url);',
  },
});
