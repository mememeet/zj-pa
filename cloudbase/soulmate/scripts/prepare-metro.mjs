// Import a local, authorized line diagram. No account, address or network access required.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createMetro } from "../functions/soulmate/metro.js";

const raw = JSON.parse(await readFile(process.argv[2], "utf8"));
if (raw.i !== "3100" || !raw.l?.length) throw Error("需要上海线路资料。");
const data = {
  city: "上海",
  source: "高德地铁图",
  imported: new Date().toISOString().slice(0, 10),
  lines: raw.l.map((line) => ({
    name: line.ln,
    loop: line.lo === "1",
    stations: line.st.map((s) => {
      const [lng, lat] = s.sl.split(",").map(Number);
      if (s.su !== "1" || !(lng > 120 && lng < 123 && lat > 30 && lat < 33))
        throw Error("请核对运营站点与坐标。");
      return [s.n, lng, lat];
    }),
  })),
};
const network = createMetro(data);
const dir = new URL("../.build/", import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL("metro.json", dir), JSON.stringify(data));
console.log("Imported", network.size, "stations");
