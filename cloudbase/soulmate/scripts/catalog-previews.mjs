// Generate storage derivatives only from active, approved, digest-matched catalog files.
// node catalog-previews.mjs <images-dir> <sha256-list> <empty-output-dir>

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const [input, list, out] = process.argv.slice(2);
const ids = new Set((await readFile(list, "utf8")).trim().split(/\s+/));
const files = (await readdir(input)).filter(
  (f) => /^[0-9a-f]{64}\.(jpg|jpeg|png|webp)$/i.test(f) && ids.has(f.split(".")[0]),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
await mkdir(join(out, "images"), { recursive: true });
const manifest = [];
async function work() {
  while (files.length) {
    const name = files.pop(),
      src = join(input, name),
      bytes = await readFile(src),
      id = digest(bytes);
    if (id !== name.split(".")[0]) throw Error("catalog digest mismatch");
    const { stdout } = await run("magick", ["identify", "-ping", "-format", "%w %h", src]);
    const [w, h] = stdout.split(" ").map(Number);
    const large = w * h > 90000000;
    if (!(w > 0 && h > 0) || (large && !/\.jpe?g$/i.test(name))) continue;
    const compact = large || bytes.length <= 45000;
    const result = await run(
      "magick",
      [
        ...(compact ? ["-define", "jpeg:size=1600x1600"] : []),
        src,
        "-auto-orient",
        "-colorspace",
        "sRGB",
        "-thumbnail",
        compact ? "640x640>" : "800x800>",
        "-strip",
        "-quality",
        compact ? "67" : "78",
        "webp:-",
      ],
      {
        encoding: "buffer",
        maxBuffer: 3000000,
        env: { ...process.env, MAGICK_THREAD_LIMIT: "1" },
      },
    );
    if (result.stdout.length >= bytes.length) continue;
    const file = digest(result.stdout) + ".webp";
    await writeFile(join(out, "images", file), result.stdout);
    manifest.push({
      id,
      file,
      bytes: bytes.length,
      previewBytes: result.stdout.length,
    });
  }
}
await Promise.all(Array.from({ length: 4 }, work));
await writeFile(
  join(out, "manifest.json"),
  JSON.stringify(manifest.sort((a, b) => a.id.localeCompare(b.id))),
);
console.log({
  eligible: ids.size,
  generated: manifest.length,
  bytes: manifest.reduce((sum, r) => sum + r.previewBytes, 0),
});
