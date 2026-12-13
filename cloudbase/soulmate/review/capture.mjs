// Run helpers inside ego-browser nodejs; no browser is launched here.
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../evidence/2026-12-07-formal/", import.meta.url);
export async function capture(page, role, title, outcome, extra = {}) {
  if (
    await page.evaluate(() =>
      [...document.querySelectorAll('input[type="password"]')].some((x) => x.value),
    )
  )
    throw new Error("Never capture a filled credential form");
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );
  const list = JSON.parse(await readFile(new URL("steps.json", root), "utf8"));
  const index = list.length + 1;
  const image = `${String(index).padStart(3, "0")}-${role}.png`;
  await page.screenshot({ path: new URL(image, root).pathname });
  const step = { index, role, title, outcome, image, time: new Date().toISOString(), ...extra };
  list.push(step);
  await writeFile(new URL("steps.json", root), JSON.stringify(list, null, 2));
  console.log({ step: index, role, title, image });
  return step;
}
