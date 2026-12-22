import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const sharp = createRequire(new URL("../../../packages/adapters/package.json", import.meta.url))(
  "sharp",
);
const assets = new URL("../src/assets/", import.meta.url);
const logo = await readFile(new URL("logo-vertical.svg", assets), "utf8");
const mark = logo.replace(/<g id="companion"[\s\S]*?<\/g>/, "");
const heart = logo.match(/<path id="heart"[^>]+\/>/)[0];
const eyes = logo.match(/<path id="eyes"[^>]+\/>/)[0];
async function render(name, svg, width) {
  await sharp(Buffer.from(svg), { density: 288 })
    .resize({ width })
    .png({ compressionLevel: 9 })
    .toFile(fileURLToPath(new URL(`${name}.png`, assets)));
}

for (const [name, svg] of [
  ["logo-vertical", logo],
  ["opening-mark", mark],
]) {
  await render(name, svg, 651);
  await render(`${name}-on-dark`, svg.replace('color="#191816"', 'color="#f4f3ee"'), 651);
}

const layer = (content, box = "0 -13.4 160 160") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${content}</svg>`;
await render("companion", layer(heart + eyes), 240);
await render("opening-heart", layer(heart), 432);
await render("opening-eyes", layer(eyes, "51 44 58 32"), 174);
