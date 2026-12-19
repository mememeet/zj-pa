const { PublicError } = require("./business");

const uuid = (s) =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
const text = (s) => typeof s === "string" && s.trim() && s.length <= 160 && !/[\r\n]/.test(s);
const date = (s) => text(s) && /(?:Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s));
const positive = (n) => Number.isFinite(n) && n > 0;
const integer = (n) => positive(n) && Number.isSafeInteger(n);
const target = { id: uuid };
const current = { ...target, revision: integer };
const ops = {
  ops: {},
  appoint: { receiver: uuid, projectKey: text, agency: text, label: text },
  disable: target,
  file: {
    itemKey: text,
    deskId: uuid,
    phase: text,
    layout: text,
    saleBatch: text,
    areaSqm: positive,
    totalWan: positive,
    priceBasis: text,
    scope: text,
    authorityRef: text,
    saleProof: text,
    validFrom: date,
    validUntil: date,
    saleUntil: date,
    timeoutMinutes: integer,
    updater: text,
    channel: text,
  },
  approve: { ...target, stage: (s) => s === "pending", reviewRef: text },
  stop: { ...target, stage: (s) => s === "pending" || s === "approved" },
  reassign: { ...current, deskId: uuid, handoffRef: text },
  close: { ...current, resolutionRef: text },
};
const actions = {
  list: {},
  inquire: target,
  withdraw: current,
  transfer: current,
  receive: current,
  verify: { ...current, verificationRef: text, meetingPoint: text, visitAt: date },
  consent: { ...current, disclosure: (s) => s && typeof s === "object" && !Array.isArray(s) },
  submit: current,
  ack: {
    ...current,
    receipt: text,
    decision: (s) => ["accepted", "duplicate", "conflict"].includes(s),
  },
  schedule: current,
  arrive: current,
  show: current,
  finish: { ...current, outcome: text, settlementRef: text },
  dispute: { ...current, reason: text },
};

async function dispatch(owner, op, input, requestId, rpc) {
  const action = input?.action;
  const admin = Object.hasOwn(ops, action);
  if (op !== "newHome" || typeof action !== "string" || (!admin && !Object.hasOwn(actions, action)))
    throw new PublicError("请选择有效的新房操作。");
  const write = action !== "list" && action !== "ops";
  const fields = {
    ...(admin ? ops[action] : { assistantId: uuid, ...actions[action] }),
    ...(action === "list" && Object.hasOwn(input, "itemKey") ? { itemKey: text } : {}),
    ...(write ? { agreed: (v) => v === true } : {}),
  };
  if (
    (write && !uuid(requestId)) ||
    Object.keys(input).length !== Object.keys(fields).length + 1 ||
    !Object.entries(fields).every(([k, check]) => Object.hasOwn(input, k) && check(input[k]))
  )
    throw new PublicError("请核对新房资料、授权和操作版本。");
  return rpc(owner, op, input, requestId);
}

module.exports = { dispatch };
