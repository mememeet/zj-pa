const { PublicError } = require("./business");
const { storageLink } = require("./storage-link");

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const slots = ["idFront", "idBack", "qualification", "license", "authorization"];
const bucket = "soulmate-broker-private";
function privateStorage() {
  const accessKey = process.env.SOULMATE_STORAGE_APIKEY;
  if (!accessKey) throw new PublicError("证件存储暂时不可用。");
  return require("@cloudbase/node-sdk")
    .init({ env: process.env.TCB_ENV || process.env.SCF_NAMESPACE, accessKey })
    .storage.from(bucket);
}
function check(valid) {
  if (!valid) throw new PublicError("请核对入驻资料和操作内容。");
}
function identifier(value) {
  return typeof value === "string" && uuid.test(value);
}
function only(value, keys) {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
  );
}
function field(value, limit, required = true) {
  check(
    typeof value === "string" &&
      value.length <= limit &&
      (!required || value.trim()) &&
      !/\d{9}/.test(value.normalize("NFKC").replace(/[\s-]/g, "")),
  );
}
function validate(arg) {
  switch (arg?.action) {
    case "intent":
      only(arg, ["action", "assistantId", "slot", "mime", "size"]);
      check(
        identifier(arg.assistantId) &&
          slots.includes(arg.slot) &&
          ["image/jpeg", "image/png"].includes(arg.mime) &&
          Number.isInteger(arg.size) &&
          arg.size > 0 &&
          arg.size <= 10485760,
      );
      break;
    case "submit": {
      only(arg, [
        "action",
        "assistantId",
        "kind",
        "name",
        "city",
        "area",
        "organization",
        "agreed",
        "documents",
      ]);
      check(
        identifier(arg.assistantId) &&
          arg.agreed === true &&
          ["personal", "organization"].includes(arg.kind),
      );
      field(arg.name, 30);
      field(arg.city, 30);
      require("./identity").brokerCity(arg.city);
      field(arg.area, 120);
      const organization = arg.kind === "organization";
      field(arg.organization ?? "", 80, organization);
      const needed = organization ? slots : slots.slice(0, 3);
      only(arg.documents, needed);
      const ids = needed.map((key) => arg.documents[key]);
      check(ids.every(identifier) && new Set(ids).size === needed.length);
      break;
    }
    case "queue":
      only(arg, ["action"]);
      break;
    case "preview":
      only(arg, ["action", "applicationId", "slot"]);
      check(identifier(arg.applicationId) && slots.includes(arg.slot));
      break;
    case "decide":
      only(arg, ["action", "applicationId", "approve", "reason"]);
      check(identifier(arg.applicationId) && typeof arg.approve === "boolean");
      field(arg.reason, 200, !arg.approve);
      break;
    default:
      check(false);
  }
}

async function dispatch(owner, op, arg, requestId, rpc, storage = privateStorage) {
  check(
    typeof owner === "string" &&
      owner.trim().length >= 3 &&
      owner.length <= 200 &&
      op === "brokerIntake" &&
      identifier(requestId),
  );
  validate(arg);
  const result = await rpc(owner, op, arg, requestId);
  if (arg.action !== "intent" && arg.action !== "preview") return result;
  const upload = arg.action === "intent";
  const parts = typeof result?.path === "string" ? result.path.split("/") : [];
  check(
    parts.length === 2 &&
      identifier(parts[0]) &&
      identifier(parts[1].split(".")[0]) &&
      /^[a-f\d-]{36}\.(jpg|png)$/.test(parts[1]) &&
      (!upload || parts[1].split(".")[0] === result.id),
  );
  try {
    const client = storage();
    const { data, error } = upload
      ? await client.createSignedUploadUrl(result.path, { upsert: false })
      : await client.createSignedUrl(result.path, 60);
    if (error || !data) throw Error();
    const url = storageLink(data.fullSignedURL || data.signedUrl);
    return upload ? { id: result.id, url } : { url };
  } catch {
    throw new PublicError("证件存储暂时不可用，请稍后重试。");
  }
}
module.exports = { dispatch };
