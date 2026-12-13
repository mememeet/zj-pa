// Some SDK versions prepend the PG gateway prefix to an already absolute path.
// Keep the signed query intact and only collapse that exact duplicated prefix.
function storageLink(value) {
  const url = new URL(value);
  if (url.protocol !== "https:") throw Error("Invalid private storage link");
  url.pathname = url.pathname.replace(/^\/v1\/storages(?:\/v1\/storages)+\//, "/v1/storages/");
  return url.href;
}
module.exports = { storageLink };
