const assert = require("node:assert/strict");
const { test } = require("node:test");
const { storageLink } = require("./storage-link");
test("private storage links collapse only the duplicated SDK prefix and retain the signature", () => {
  const url =
    "https://storage.example/v1/storages/v1/storages/object/upload/sign/bucket/file?token=fixture%2Bsignature";
  assert.equal(
    storageLink(url),
    "https://storage.example/v1/storages/object/upload/sign/bucket/file?token=fixture%2Bsignature",
  );
  const normal = "https://storage.example/v1/storages/object/sign/bucket/file?token=fixture";
  assert.equal(storageLink(normal), normal);
  assert.throws(() => storageLink("http://storage.example/file"));
});
