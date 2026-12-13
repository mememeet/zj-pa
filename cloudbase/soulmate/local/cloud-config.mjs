import { readFile } from "node:fs/promises";
export async function cloudConfig() {
  const source = await readFile(new URL("../../../apps/web/.env.local", import.meta.url), "utf8");
  const values = Object.fromEntries(
    source
      .split("\n")
      .filter((x) => /^[A-Z_]+=/.test(x))
      .map((x) => {
        const i = x.indexOf("=");
        return [
          x.slice(0, i),
          x
            .slice(i + 1)
            .trim()
            .replace(/^['"]|['"]$/g, ""),
        ];
      }),
  );
  if (!values.VITE_SOULMATE_ENV) throw Error("CloudBase environment is missing");
  return {
    env: values.VITE_SOULMATE_ENV,
    region: values.VITE_SOULMATE_REGION || "ap-shanghai",
    accessKey: values.VITE_SOULMATE_ACCESS_KEY,
  };
}
