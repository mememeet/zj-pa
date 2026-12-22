import "./brand-assets.mjs";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const web = createRequire(new URL("../../web/package.json", import.meta.url));
const adapters = createRequire(new URL("../../../packages/adapters/package.json", import.meta.url));
const sharp = adapters("sharp");
const React = web("react");
const { renderToStaticMarkup } = web("react-dom/server");
const lucide = web("lucide-react");
const tokens = JSON.parse(await readFile(new URL("src/design/tokens.json", root), "utf8"));
const css = (palette) =>
  Object.entries(palette)
    .map(([key, value]) => `--sm-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${value};`)
    .join("");
const constants = Object.entries(tokens.motion)
  .map(([key, value]) => `--motion-${key}:${typeof value === "number" ? `${value}ms` : value};`)
  .join("");
await mkdir(new URL("src/styles/", root), { recursive: true });
await writeFile(
  new URL("src/styles/tokens.wxss", root),
  `/* Generated from design/tokens.json. */\npage,.theme-light{${css(tokens.light)}${constants}}\n.theme-dark{${css(tokens.dark)}}\n@media(prefers-color-scheme:dark){page,.theme-system{${css(tokens.dark)}}}\n@media(prefers-reduced-motion:reduce){page{--motion-panel:0ms;--motion-exit:0ms;--motion-fast:0ms;}}\n`,
);
await writeFile(
  new URL("src/design/tokens.ts", root),
  `// Generated from tokens.json.\nexport const design = ${JSON.stringify(tokens, null, 2)} as const;\n`,
);
const names = [
  "menu",
  "mic",
  "compass",
  "heart",
  "utensils",
  "x",
  "plus",
  "arrow-up",
  "chevron-right",
  "chevron-left",
  "ellipsis",
  "camera",
  "car-front",
  "mountain",
  "move",
  "sofa",
  "user-round",
  "plug",
  "brain",
  "palette",
  "bell",
  "log-out",
  "file-text",
  "paperclip",
  "share-2",
  "check",
  "circle-check",
  "circle-alert",
  "loader-circle",
  "refresh-cw",
  "house",
  "grid-2x2",
  "building-2",
  "briefcase-business",
  "search",
  "copy",
  "download",
  "external-link",
  "sun",
  "moon",
  "monitor",
  "trash-2",
  "pencil",
  "calendar-days",
  "clock",
  "image",
  "check-check",
  "shield-check",
  "arrow-left",
];
const manifest = {
  source: "lucide-react",
  strokeWidth: 1.75,
  icons: names,
  mascot: { source: "apps/web/src/pages/soulmate/xiaoan.png", sha256: "" },
};
for (const [theme, palette] of Object.entries({ light: tokens.light, dark: tokens.dark })) {
  for (const tone of ["ink", "muted", "deep", "danger", "success", "inverse"]) {
    const color = tone === "inverse" ? palette.paper : palette[tone];
    const folder = new URL(`src/assets/icons/${theme}/${tone}/`, root);
    await mkdir(folder, { recursive: true });
    for (const name of names) {
      const component =
        lucide[
          name
            .split("-")
            .map((p) => p[0].toUpperCase() + p.slice(1))
            .join("")
        ];
      if (!component) throw Error(`Missing Lucide icon: ${name}`);
      const svg = renderToStaticMarkup(
        React.createElement(component, { size: 72, color, strokeWidth: 1.75 }),
      );
      await sharp(Buffer.from(svg))
        .png({ compressionLevel: 9 })
        .toFile(fileURLToPath(new URL(`${name}.png`, folder)));
    }
  }
}
await writeFile(
  new URL("src/assets/lucide-license.txt", root),
  await readFile(new URL("../../web/node_modules/lucide-react/LICENSE", import.meta.url)),
);
const source = await readFile(new URL("../../web/src/pages/soulmate/xiaoan.png", import.meta.url));
manifest.mascot.sha256 = createHash("sha256").update(source).digest("hex");
await sharp(source)
  .resize({ width: 336, height: 336, fit: "inside", withoutEnlargement: true })
  .png({ compressionLevel: 9 })
  .toFile(fileURLToPath(new URL("src/assets/xiaoan.png", root)));
await writeFile(new URL("src/design/assets.json", root), JSON.stringify(manifest, null, 2));
console.log(`Generated original mascot and ${names.length} Lucide icons in both themes.`);
