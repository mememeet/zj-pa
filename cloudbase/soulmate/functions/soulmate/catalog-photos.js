// Only receives already-authorized catalog media. Private user assets never use this path.
const { storageLink } = require("./storage-link");
// Bind by returned object path, never by array position. A partial batch may
// omit failed objects or return them out of order.
async function catalogLinks(ids, sign) {
  const paths = new Map();
  for (const id of ids) {
    const path =
      /^cloud:\/\/[^/]+\/property-catalog\/((?:previews\/)?[a-f0-9]{64}\.(?:png|jpg|jpeg|gif|webp))$/.exec(
        id,
      )?.[1];
    if (path) paths.set(path, id);
  }
  if (!paths.size) return { fileList: [] };
  const response = await sign([...paths.keys()]);
  const fileList = [];
  for (const item of response.data || []) {
    const path = item.path?.replace(/^property-catalog\//, "");
    if (item.error || !paths.has(path) || !item.fullSignedURL) continue;
    fileList.push({
      fileID: paths.get(path),
      tempFileURL: storageLink(item.fullSignedURL),
    });
  }
  return { fileList };
}
function catalogSigner(getLinks, now = Date.now) {
  const recent = new Map();
  return async (items) => {
    const files = [
      ...new Set(
        items.flatMap((x) => [x.preview_file_id, x.cover_file_id, x.file_id]).filter(Boolean),
      ),
    ];
    const urls = new Map();
    const start = now();
    for (const id of files) {
      const hit = recent.get(id);
      if (hit && hit.until > start) urls.set(id, hit.url);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const missing = files.filter((id) => !urls.has(id));
      if (!missing.length) break;
      for (let i = 0; i < missing.length; i += 40) {
        const batch = missing.slice(i, i + 40);
        try {
          const response = await getLinks(batch, attempt);
          for (const f of response.fileList || []) {
            if (!batch.includes(f.fileID) || !f.tempFileURL?.startsWith("https://")) continue;
            urls.set(f.fileID, f.tempFileURL);
            if (recent.size >= 256) recent.delete(recent.keys().next().value);
            recent.set(f.fileID, { url: f.tempFileURL, until: start + 45000 });
          }
        } catch {
          // Keep the successful subset and retry only missing links once.
        }
      }
    }
    if (urls.size < files.length)
      console.warn("catalog_images_unavailable", files.length - urls.size);
    for (const x of items) {
      if (x.file_id) {
        const full = urls.get(x.file_id);
        x.url = urls.get(x.preview_file_id) || full || "";
        if (full && x.url !== full) x.original = full;
      }
      delete x.preview_file_id;
      if (x.cover_file_id) x.cover_url = urls.get(x.cover_file_id) || "";
      delete x.file_id;
      delete x.cover_file_id;
    }
  };
}
module.exports = { catalogSigner, catalogLinks };
