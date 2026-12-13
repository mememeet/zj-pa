// Import a normalized ODbL snapshot without querying a map provider.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createMetro } from "../functions/soulmate/metro.js";

const data = JSON.parse(await readFile(process.argv[2], "utf8"));
if (
  data.city !== "上海" ||
  data.coordinates !== "GCJ-02" ||
  data.license !== "https://opendatacommons.org/licenses/odbl/1-0/" ||
  data.copyright !== "https://www.openstreetmap.org/copyright" ||
  !data.source?.includes("OpenStreetMap") ||
  !data.imported ||
  !data.lines?.length
)
  throw Error("需要标明来源、日期与许可的上海线路资料。");
for (const line of data.lines)
  for (const [, lng, lat] of line.stations)
    if (
      !(
        Number.isFinite(lng) &&
        Number.isFinite(lat) &&
        lng > 120 &&
        lng < 123 &&
        lat > 30 &&
        lat < 33
      )
    )
      throw Error("请核对运营站点与坐标。");
const network = createMetro(data);
const dir = new URL("../.build/", import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL("metro.json", dir), JSON.stringify(data));
console.log("Imported", network.size, "stations");
