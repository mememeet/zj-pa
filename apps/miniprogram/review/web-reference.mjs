import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { createServer } = await import(require.resolve("vite"));
const root = fileURLToPath(new URL("../../web/", import.meta.url));
const mock = fileURLToPath(new URL("./web-client.ts", import.meta.url));
process.chdir(root);
const server = await createServer({
  root,
  server: { port: 19734, strictPort: true, host: "127.0.0.1" },
  plugins: [
    {
      name: "local-soulmate-ui-reference",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "@rakazo/i18n/locales/zh-CN/messages.po")
          return resolve(root, "../../packages/i18n/locales/zh-CN/messages.po");
        if (importer?.replaceAll("\\", "/").includes("/pages/soulmate/") && source === "./client")
          return mock;
      },
    },
  ],
});
await server.listen();
console.log(
  "Existing Web UI, local fixtures only: http://127.0.0.1:19734/soulmate/?scenario=buyer",
);
