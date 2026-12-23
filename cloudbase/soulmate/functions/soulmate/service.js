const {
  recommendationRules,
  splitListings,
  explainMatches,
  propertyKind,
  privateChecks,
  preferenceOrder,
  savedPrivate,
  saveBuyerForm,
} = require("./buyer-search");
const { chatRoute, localMetro } = require("./metro");
const { intakeReply, criteria } = require("./intake");
const { reviewedHome, homes } = require("./seller-home");
const crypto = require("node:crypto");
const { normalize, PublicError, reads, businessRoles, journeyActions } = require("./business");
const { endpoint } = require("./provider");
const { instructions } = require("./soulmate.prompt.ts");
const { parseReply } = require("./reply");
const {
  brokerMaterialSlots,
  createBrokerVerifier,
  maskIdCard,
  hashIdCard,
  sealIdCard,
} = require("./broker-verification");

const roles = new Set(["buyer", "seller", "broker"]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const publicOps = new Set([
  "overviewState",
  "overviewName",
  "overviewSend",
  "overviewChoose",
  "overviewGrant",
  "overviewRevoke",
  "overviewRead",
  "bootstrap",
  "createAssistant",
  "preferences",
  "state",
  "draft",
  "send",
  "retryRun",
  "cancelRun",
  "saveMemory",
  "deleteMemory",
  "saveConnection",
  "deleteConnection",
  "assetIntent",
  "assetCommit",
  "assetUrl",
  "projectQuestion",
  "newHome",
  "discoverySearch",
  "discoveryResolve",
  "sellerMarket",
  "mandates",
  "brokerIntake",
  "brokerMatch",
  "directConnect",
  "contactFeedback",
  "billing",
  "metroRoutes",
  "businessRead",
  "business",
  "approveProposal",
  "rejectProposal",
  "retryJob",
  "registerRunner",
  "worker",
  "reviewOpsHome",
  "reviewOperation",
  "opsHome",
  "opsBrokerDetail",
  "opsBrokerMaterial",
  "opsListingEvidence",
  "opsOperation",
  "brokerMaterialIntent",
  "brokerMaterialCommit",
  "brokerMaterialUrl",
  "brokerOcrMaterial",
  "brokerVerifyStep",
  "creditProfile",
  "creditFeedback",
  "acceptCharter",
  "identityStatus",
  "requestIdentityReview",
  "authorizeIdentityReview",
  "opsIdentityReviews",
  "opsReviewIdentity",
  "submitCreditAppeal",
  "completeCharterQuiz",
  "systemMessages",
  "markSystemMessagesRead",
]);
const extras = require("./extras");
function requireValue(test, message) {
  if (!test) throw new PublicError(message);
}
function string(value, max = 1000) {
  requireValue(typeof value === "string" && value.trim().length <= max, "输入内容格式或长度有误。");
  return value.trim();
}
function id(value) {
  requireValue(typeof value === "string" && uuid.test(value), "事项编号无效。");
  return value;
}
function normalizeEvent(event) {
  requireValue(
    event &&
      typeof event === "object" &&
      JSON.stringify(event).length < (event.op === "worker" ? 650000 : 40000),
    "请求内容过长。",
  );
  requireValue(publicOps.has(event.op) || extras.isExtraOp(event.op), "此操作当前不可用。");
  const arg = event.input ?? {};
  requireValue(arg && typeof arg === "object" && !Array.isArray(arg), "输入内容格式有误。");
  if (arg.assistantId !== undefined) id(arg.assistantId);
  return {
    op: event.op,
    arg,
    requestId: event.requestId ? id(event.requestId) : crypto.randomUUID(),
  };
}
function createService({
  rpc,
  box,
  complete,
  assetUrl,
  runtime,
  readMaterial,
  readStorageBuffer,
  brokerVerifier,
  idHashSecret,
  wake,
  defaultConnection,
}) {
  const verifier = brokerVerifier || createBrokerVerifier({ readFileBuffer: readStorageBuffer });
  const isolatedSandboxVerifier = brokerVerifier
    ? null
    : createBrokerVerifier({ env: { BROKER_VERIFY_PROVIDER: "sandbox" } });
  async function verificationFor(owner, { allowAnyIsolatedSeat = false } = {}) {
    if (verifier.provider === "sandbox") {
      const seat = await rpc(owner, "reviewInfo", {});
      requireValue(
        seat?.isolated && (allowAnyIsolatedSeat || seat.seat === "broker"),
        "模拟核验仅限隔离联调账号。",
      );
      return verifier;
    }
    if (isolatedSandboxVerifier && process.env.BROKER_VERIFY_ISOLATED_SANDBOX !== "0") {
      const seat = await rpc(owner, "reviewInfo", {});
      if (seat?.isolated && (allowAnyIsolatedSeat || seat.seat === "broker")) {
        return isolatedSandboxVerifier;
      }
    }
    return verifier;
  }
  const sourceRpc = rpc;
  rpc = async (...args) => require("./reply").readableReplyState(await sourceRpc(...args));
  const defaultBindings = new Map();
  const overview = require("./overview").createOverview({
    rpc,
    complete,
    defaultConnection,
    box,
    ensureDefaultConnection,
  });
  async function ensureDefaultConnection(owner) {
    if (defaultBindings.has(owner)) return defaultBindings.get(owner);
    const pending = bindDefaultConnection(owner);
    defaultBindings.set(owner, pending);
    try {
      return await pending;
    } finally {
      defaultBindings.delete(owner);
    }
  }
  async function bindDefaultConnection(owner) {
    const config = await defaultConnection?.();
    if (!config) return;
    const boot = await rpc(owner, "bootstrap", {});
    const missing = boot.assistants.filter(
      (a) => !boot.connections.some((c) => c.assistant_ids.includes(a.id)),
    );
    if (!missing.length) return;
    requireValue(config.encryptedSecret && config.settings, "默认模型连接尚未配置。");
    box.open(config.encryptedSecret);
    const existing = boot.connections.find(
      (c) => c.label === config.label && c.settings.execution === "cloud",
    );
    const input = {
      ...(existing ? { id: existing.id } : {}),
      label: string(config.label || "AI模型", 40),
      settings: { ...config.settings, execution: "cloud" },
      secret: config.encryptedSecret,
      assistantIds: [...new Set([...(existing?.assistant_ids || []), ...missing.map((a) => a.id)])],
    };
    input._fingerprint = crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
    await rpc(owner, "saveConnection", input, crypto.randomUUID());
  }
  const agent = runtime
    ? require("./agent-host").createAgentHost({
        rpc,
        box,
        runtime,
        complete,
        readMaterial,
        prepareBusiness,
        defer: !!wake,
      })
    : null;
  async function execute(owner, assistantId, runId, onReply) {
    if (agent) {
      // Return this turn's actual receipt. Durable jobs still cover disconnects and other owners.
      return agent.execute(owner, assistantId, runId, "cloud", onReply);
    }
    const attemptId = crypto.randomUUID();
    const internal = (op, input) =>
      rpc(owner, op, { assistantId, runId, attemptId, ...input }, crypto.randomUUID());
    const claim = await internal("claimRun");
    if (!claim.claimed) return rpc(owner, "state", { assistantId });
    try {
      const context = await internal("runtimeContext");
      requireValue(context.connection, "小安暂时无法连接服务，请稍后重试。");
      const state = context.state;
      const history = state.messages
        .filter((m) => m.kind !== "event")
        .slice(-40)
        .map((m) => ({
          role: m.kind,
          content: m.body || "我添加了素材，请先确认可以读取的内容。",
        }));
      const response = await complete(
        context.connection.settings,
        box.open(context.connection.secret),
        [
          {
            role: "system",
            content: instructions(
              state.assistant.role,
              context.memories,
              state.assistant.role === "buyer"
                ? {
                    ...state.assistant.facts,
                    ...state.business?.demand?.fields,
                    ...state.assistant.buyer_changes?.fields,
                  }
                : state.assistant.role === "broker"
                  ? {
                      ...state.business?.brokerDraft,
                      status: state.business?.broker?.status,
                      reviewNote: state.business?.broker?.review_note,
                    }
                  : state.assistant.facts,
              homes(state),
            ),
          },
          ...history,
        ],
      );
      const reply = intakeReply(parseReply(response), { runs: [], ...state }, runId);
      return await internal("finishRun", saveBuyerForm(reply, state, runId));
    } catch (error) {
      return internal("failRun", {
        error:
          error instanceof PublicError ? error.message : "回复暂未完成，请检查模型连接后重试。",
      });
    }
  }
  async function prepareBusiness(owner, op, arg, fingerprint, search) {
    const state = await rpc(owner, "state", { assistantId: id(arg.assistantId) });
    const { channel, action } = arg;
    const read = reads[channel]?.has(action);
    requireValue((op === "businessRead") === !!read, "业务操作类型不一致。");
    requireValue(
      arg.input && typeof arg.input === "object" && !Array.isArray(arg.input),
      "请核对事项内容。",
    );
    let filters = {};
    let rules = {};
    if (action === "listings" || (channel === "catalog" && action !== "catalogDetail")) {
      if (arg.input.searchMessageId) {
        requireValue(
          state.lastSearch?.messageId === arg.input.searchMessageId,
          "搜索条件已更新，请重新查看结果。",
        );
        search = state.lastSearch;
        if (arg.input.overrideLocation === "1") {
          const city = string(arg.input.city, 30);
          const area = string(arg.input.district || "", 30);
          requireValue(city.length > 0, "请填写城市。");
          search = {
            ...search,
            fields: { ...search.fields, city, area, scope: undefined },
            districts: [],
          };
        }
      }
      if (search) {
        arg.input.city = search.fields.city;
        arg.input.district = criteria(search.fields).district || "";
        arg.input.kind = search.kind;
        if (state.business?.demand) arg.input.demand = state.business.demand.id;
      }
      const selected = arg.input.demand
        ? state.business?.demand?.id === arg.input.demand
          ? state.business.demand
          : (
              await rpc(owner, "businessRead", {
                assistantId: arg.assistantId,
                channel: "business",
                action: "home",
                input: { demand: id(arg.input.demand) },
              })
            ).result.demand
        : undefined;
      const changes = state.assistant.buyer_changes;
      const fields = {
        ...selected?.fields,
        ...(selected && changes?.id === selected.id ? changes.fields : {}),
      };
      filters = criteria(search?.fields ?? fields);
      if (action !== "agentProperties" && state.assistant.role === "buyer") {
        rules = recommendationRules(
          search?.fields ?? fields,
          search ?? {
            checks: privateChecks(savedPrivate(state.assistant, selected)),
            priority: preferenceOrder(savedPrivate(state.assistant, selected).priority),
          },
        );
        if (!search && fields.kind && !arg.input.kind) {
          const kind = propertyKind(fields.kind);
          if (kind) filters.kind = kind;
        }
      }
      if (filters.room_options) filters.bedrooms = filters.room_options[0];
      if (search) {
        filters._resolved = true;
        if (search.kind) filters.kind = search.kind;
        if (search.districts?.length) filters.districts = search.districts;
      }
    }
    if (channel === "business") {
      requireValue(
        businessRoles[state.assistant.role]?.has(action),
        "当前知己身份不能执行此操作。",
      );
      if (action === "listings" && arg.input.query) rules.query = string(arg.input.query, 100);
      arg.input = normalize(action, arg.input);
      if (action === "applyBroker" && arg.input._kycV2) {
        arg.input.city = require("./identity").brokerCity(arg.input.city);
        const materials = await rpc(owner, "brokerMaterialResolve", {
          materialIds: arg.input.materialIds,
        });
        const useAccountKyc = arg.input.useAccountKyc === true;
        let accountKyc = null;
        if (useAccountKyc) {
          accountKyc = await rpc(owner, "identityStatus", {});
          requireValue(accountKyc?.realName === "verified", "请先完成个人实名认证（KYC）。");
        }
        const effectiveName = (useAccountKyc && accountKyc?.verifiedName) || arg.input.name;
        requireValue(Boolean(effectiveName), "请先完成个人实名认证获取本人真实姓名。");
        const report = await (await verificationFor(owner)).verifyAll({
          ...arg.input,
          name: effectiveName,
          useAccountKyc,
          accountKyc,
          materials,
        });
        if (report.blockers.length > 0) {
          throw new PublicError(report.blockers[0]);
        }
        const idNumber = arg.input.idNumber;
        const {
          _kycV2: _dropV2,
          idNumber: _dropId,
          materialIds: _dropMats,
          certQrUrl: _dropQr,
          ...rest
        } = arg.input;
        const salt =
          idHashSecret || process.env.SOULMATE_ENCRYPTION_KEY || "broker-kyc-default-salt";
        arg.input = {
          ...rest,
          name: report.identity.ocr_name || effectiveName,
          useAccountKyc,
          ...(idNumber
            ? {
                idCardMasked: maskIdCard(idNumber),
                idCardHash: hashIdCard(idNumber, salt),
                idCardEncrypted: sealIdCard(idNumber, box),
              }
            : {}),
          idCardValidUntil: report.identity.valid_until || rest.idCardValidUntil || "",
          certValidUntil: report.qualification.valid_until || rest.certValidUntil || "",
          materials,
          verification: report,
          verificationRef: rest.certNo,
          covenantVersion: "broker-kyc-v2",
          autoApprove: true,
        };
      }
      if (action === "listings")
        arg.input._match = {
          ...rules,
          ...filters,
          district: arg.input.district || filters.district || "",
        };
      arg.input._fingerprint = fingerprint;
    } else if (channel === "journey") {
      requireValue(read || journeyActions.has(action), "此流程操作当前不可用。");
      if (!read && !["draftCreate", "draftAssist", "demandAssist", "open"].includes(action)) {
        if (action.startsWith("draft")) id(arg.input.draft);
        else id(arg.input.case);
        requireValue(
          Number.isSafeInteger(arg.input.revision) && arg.input.revision > 0,
          "事项版本无效，请重新打开详情。",
        );
      }
      if (action === "open") {
        id(arg.input.listing);
        id(arg.input.demand);
        requireValue(
          Number.isSafeInteger(arg.input.demand_revision) && arg.input.demand_revision > 0,
          "需求版本无效。",
        );
      }
      if (action === "search" || action === "searchPermission" || action === "demandAssist")
        id(arg.input.demand);
      if (arg.input.data !== undefined)
        requireValue(
          arg.input.data && typeof arg.input.data === "object" && !Array.isArray(arg.input.data),
          "事项内容格式有误。",
        );
      const details = arg.input.data || {};
      if (action === "draftSubmit") {
        const target = homes(state).find((d) => d.id === arg.input.draft);
        if (arg.input.review || target?.body?.intake) {
          if (target?.body.evidence_ref && arg.input.review && !arg.input.review.evidence_ref)
            arg.input.review.evidence_ref = target.body.evidence_ref;
          arg.input.review = reviewedHome(arg.input);
        }
      }
      if (action === "book" || (action === "bookingReply" && details.decision === "counter")) {
        requireValue(
          typeof details.time === "string" &&
            /(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(details.time) &&
            Number.isFinite(Date.parse(details.time)) &&
            Date.parse(details.time) > Date.now(),
          "请选择未来的预约时间，并确认时区。",
        );
      }
      if (["message", "humanAnswer", "visit", "serviceProgress"].includes(action))
        requireValue(string(details.text, 1000).length > 0, "请填写需要提交的内容。");
      if (action === "humanAnswer") {
        if (details.sync_to_profile !== undefined)
          requireValue(typeof details.sync_to_profile === "boolean", "同步选项格式有误。");
        if (details.field_path !== undefined)
          requireValue(string(details.field_path, 160).length > 0, "字段路径格式有误。");
        if (details.archive !== undefined)
          requireValue(["consult", "private"].includes(details.archive), "请选择答复保存范围。");
        // Only the seller's confirmed text may be copied. Public listing edits
        // require a separate publication and review.
        delete details.profile_patch;
        delete details.field_meta_patch;
      }
      if (action === "bookingReply")
        requireValue(
          ["confirm", "counter", "cancel"].includes(details.decision),
          "请选择预约回复。",
        );
      arg.input = { ...arg.input, op: action };
    } else {
      requireValue(
        channel === "catalog" && state.assistant.role === "buyer" && read,
        "当前知己无法查看这些房源。",
      );
      if (action !== "catalogDetail") {
        requireValue(string(arg.input.city || "", 30).length > 0, "请先选择找房城市。");
        arg.input = {
          ...arg.input,
          ...filters,
          district: arg.input.district || filters.district || "",
        };
      }
      arg.input = normalize(action, arg.input);
      Object.assign(arg.input, rules);
      for (const key of ["_resolved", "room_options", "districts", "min_price_wan"])
        if (filters[key] !== undefined) arg.input[key] = filters[key];
      arg.input._fingerprint = fingerprint;
    }
    if (op === "business") {
      requireValue(string(arg.label, 100).length > 0, "请确认操作内容。");
      // Explicitly confirmed fields only; arbitrary client facts never enter the model context.
      arg.facts =
        action === "save" ? arg.input.fields : action === "create" ? arg.input.fields : {};
    }

    return arg;
  }
  const localWorker = agent ? require("./local-runner").createRunnerHost({ rpc, agent }) : null;
  async function dispatch(owner, event, onReply, context = {}) {
    requireValue(typeof owner === "string" && owner.length > 0 && owner.length < 300, "请先登录。");
    const { op, arg, requestId } = normalizeEvent(event);
    if (op.startsWith("overview")) {
      if (op === "overviewName")
        requireValue(
          Array.from(string(arg.name, 100)).length >= 1 && Array.from(arg.name.trim()).length <= 12,
          "名字需要1到12个字。",
        );
      if (op === "overviewSend") requireValue(string(arg.text, 6000).length > 0, "请先填写想法。");
      if (op === "overviewChoose") {
        id(arg.turnId);
        id(arg.assistantId);
      }
      if (["overviewGrant", "overviewRead"].includes(op)) id(arg.sessionId);
      if (["overviewRevoke", "overviewRead"].includes(op)) id(arg.grantId);
      if (op === "overviewGrant") {
        id(arg.assistantId);
        requireValue(arg.agreed === true, "请核对读取范围后确认。");
        requireValue(
          Array.isArray(arg.scopes) &&
            arg.scopes.length > 0 &&
            arg.scopes.length <= 2 &&
            arg.scopes.every((s) => ["messages", "memory"].includes(s)),
          "请选择读取范围。",
        );
        requireValue(["once", "session"].includes(arg.duration), "请选择授权有效期。");
      }
      return overview.dispatch(owner, op, arg, requestId);
    }
    // The fingerprint precedes encryption so a retried save uses the same operation identity.
    const fingerprint = crypto
      .createHash("sha256")
      .update(JSON.stringify([op, arg]))
      .digest("hex");
    const call = (operation, input = arg) => rpc(owner, operation, input, requestId);
    if (op === "newHome") return require("./new-home").dispatch(owner, op, arg, requestId, rpc);
    if (op === "projectQuestion")
      return require("./project-guide").dispatch(owner, op, arg, requestId, rpc);
    if (op === "discoverySearch" || op === "discoveryResolve")
      return require("./discovery").dispatch(owner, op, arg, requestId, rpc);
    if (op === "sellerMarket")
      return require("./seller-market").dispatch(owner, op, arg, requestId, rpc);
    if (op === "brokerIntake")
      return require("./broker-intake").dispatch(owner, op, arg, requestId, rpc);
    if (op === "mandates") return require("./mandates").dispatch(owner, op, arg, requestId, rpc);
    if (op === "brokerMatch")
      return require("./broker-match").dispatch(owner, op, arg, requestId, rpc, context);
    if (op === "directConnect")
      return require("./direct-connect").dispatch(owner, op, arg, requestId, rpc, context);
    if (op === "contactFeedback") {
      requireValue(["submit", "pending", "review"].includes(arg.action), "请核对反馈操作。");
      if (arg.action !== "pending") id(arg.blockId);
      if (arg.action === "submit") id(arg.assistantId);
      if (arg.action === "review")
        requireValue(["false_positive", "keep_blocked"].includes(arg.decision), "请核对处理结果。");
      const fields =
        arg.action === "pending"
          ? ["action"]
          : ["action", "blockId", arg.action === "submit" ? "assistantId" : "decision"];
      requireValue(
        Object.keys(arg).every((key) => fields.includes(key)),
        "仅可反馈本次拦截。",
      );
      return call(op);
    }
    if (op === "billing")
      return require("./billing").dispatch(owner, op, arg, requestId, rpc, context);
    if (op === "metroRoutes") {
      const state = await call("state", { assistantId: id(arg.assistantId) });
      requireValue(state.assistant.role === "buyer", "请在买房知己中查看路线。");
      if (arg.exportData === true) {
        const data = localMetro()?.snapshot;
        requireValue(data, "暂无地铁线路资料。");
        return data;
      }
      requireValue(
        Array.isArray(arg.stations) && arg.stations.length >= 1 && arg.stations.length <= 4,
        "请选择一至四项。",
      );
      const graph = localMetro();
      requireValue(
        graph && graph.city === string(arg.city, 30).replace(/市$/, ""),
        "暂无该城市的地铁线路资料。",
      );
      return graph.plan(
        arg.stations.map((value) => string(value, 300)),
        string(arg.destination || "", 80),
      );
    }
    if (op === "registerRunner") {
      requireValue(
        typeof arg.publicKey === "string" &&
          arg.publicKey.length < 1000 &&
          crypto.createPublicKey(arg.publicKey).asymmetricKeyType === "ed25519",
        "执行器公钥无效。",
      );
      arg.label = string(arg.label || "本机执行器", 40);
    }
    if (op === "worker") {
      requireValue(localWorker, "执行器尚未配置。");
      return localWorker(owner, arg);
    }
    if (op === "approveProposal") {
      id(arg.assistantId);
      id(arg.id);
      requireValue(agent, "Agent尚未配置。");
      return agent.approve(owner, arg);
    }
    if (op === "rejectProposal") {
      id(arg.assistantId);
      id(arg.id);
    }
    if (op === "retryJob") {
      id(arg.assistantId);
      id(arg.jobId);
      const state = await call("jobRetry", arg);
      if (agent) await agent.drain(owner, "cloud", true);
      return agent ? call("state", { assistantId: arg.assistantId }) : state;
    }
    if (op === "reviewOperation" || op === "opsOperation") {
      requireValue(
        [
          "reviewListing",
          "reviewBroker",
          "testReceipt",
          "brokerTestReceipt",
          "evidence",
          "creditAdjust",
          "creditAppealReview",
          "resolveDeal",
          "resolveBillingIdentity",
          "resolveSubscriptionOverlap",
        ].includes(arg.action),
        "运营操作未开放。",
      );
      requireValue(
        arg.input && typeof arg.input === "object" && !Array.isArray(arg.input),
        "请核对审核操作内容。",
      );
      if (arg.action.startsWith("review")) arg.input = normalize(arg.action, arg.input);
      else if (arg.action === "creditAdjust") {
        const input = arg.input;
        const checks = ["receiptChecked", "objectionChecked", "intentional"];
        const fields = {
          deal_regret_repeat: ["caseId", "occurredAt", "responsibility"],
          chat_misconduct: ["caseId", "buyerStatement", "sellerStatement", "unexcused"],
          payment_overdue: ["caseId", "dealId", "writtenNotice", ...checks],
          fake_info_expel: ["listingId", "intentional", "severe"],
          info_inaccurate: ["listingId"],
        };
        const code = string(input.eventCode ?? "", 40);
        requireValue(code === input.eventCode && Object.hasOwn(fields, code), "信用事件类型无效。");
        const allowed = ["accountId", "eventCode", "evidenceRef", "reason", ...fields[code]];
        requireValue(
          Object.keys(input).every((key) => allowed.includes(key)),
          "请核对信用事件的事实和免责情形。",
        );
        id(input.accountId);
        const required = (value, max = 300) => string(value ?? "", max).length > 0;
        requireValue(
          required(input.reason) && required(input.evidenceRef, 200),
          "请填写事实凭证编号和裁定说明。",
        );
        if (fields[code].includes("listingId")) id(input.listingId);
        else id(input.caseId);
        if (code === "deal_regret_repeat") {
          requireValue(
            input.responsibility === "unilateral" &&
              Number.isFinite(Date.parse(string(input.occurredAt ?? "", 40))),
            "请核实反悔时间和单方责任，协商解除、争议或免责不计。",
          );
        } else if (code === "chat_misconduct") {
          requireValue(
            input.unexcused === true &&
              required(input.buyerStatement) &&
              required(input.sellerStatement),
            "请核实无故爽约和双方说明。",
          );
        } else if (code === "payment_overdue") {
          id(input.dealId);
          requireValue(
            checks.every((key) => input[key] === true) && required(input.writtenNotice),
            "请核对回执和异议，证实故意拒付并填写书面告知记录。",
          );
        } else if (code === "fake_info_expel") {
          requireValue(
            input.intentional === true && input.severe === true,
            "须独立确认故意且严重。",
          );
        }
        const signed = { ...input, _fingerprint: fingerprint };
        return call(op, { ...arg, input: signed, _fingerprint: fingerprint });
      } else if (arg.action === "creditAppealReview") {
        id(arg.input.ledgerId);
        requireValue(typeof arg.input.approve === "boolean", "请选择通过或驳回申诉。");
        const reason = string(arg.input.reason || "", 300);
        requireValue(arg.input.approve || reason.length > 0, "驳回申诉时请填写原因。");
      } else if (["resolveBillingIdentity", "resolveSubscriptionOverlap"].includes(arg.action)) {
        const choices =
          arg.action === "resolveBillingIdentity"
            ? ["same", "different", "needs_evidence"]
            : ["verified", "duplicate", "needs_evidence"];
        id(arg.input.reviewId);
        requireValue(
          op === "opsOperation" &&
            Number.isSafeInteger(arg.input.version) &&
            arg.input.version > 0 &&
            arg.input.version < 2147483647 &&
            choices.includes(arg.input.decision) &&
            Object.keys(arg.input).every((key) =>
              ["reviewId", "version", "decision", "reason"].includes(key),
            ),
          "请核对复核事项、版本和处理方式。",
        );
        requireValue(string(arg.input.reason || "", 300).length > 0, "请填写核对依据。");
      } else if (arg.action === "resolveDeal") {
        id(arg.input.dealId);
        requireValue(
          op === "opsOperation" &&
            arg.input.decision === "request_reconfirm" &&
            Object.keys(arg.input).every((key) => ["dealId", "decision", "reason"].includes(key)),
          "运营仅可请求双方重新核对，不能代确认或定价。",
        );
        requireValue(string(arg.input.reason || "", 300).length > 0, "请填写成交复核说明。");
      } else {
        id(arg.input.case);
        requireValue(
          Number.isInteger(arg.input.revision) && arg.input.revision > 0,
          "事项版本无效。",
        );
      }
      arg.input._fingerprint = fingerprint;
    }
    if (op === "authorizeIdentityReview") {
      requireValue(
        Object.keys(arg).length === 2 && arg.authorized === true && arg.version === "identity-v1",
        "请使用本人账号明确授权本次实名核验。",
      );
      return call(op);
    }
    if (op === "opsReviewIdentity") {
      id(arg.reviewId);
      id(arg.receiptId);
      requireValue(
        Object.keys(arg).length === 5 &&
          arg.confirmed === true &&
          ["verified", "failed"].includes(arg.decision) &&
          string(arg.reason, 240).length >= 6,
        "请核对授权和回执，并填写复核依据。",
      );
      return call(op);
    }
    if (op === "identityStatus" || op === "requestIdentityReview" || op === "opsIdentityReviews") {
      requireValue(!Object.keys(arg).length, "请使用本人账号申请核验。");
      return call(op);
    }
    if (extras.isExtraOp(op))
      return extras.dispatchExtra(op, arg, {
        id,
        string,
        requireValue,
        call,
        getVerifier: () => verificationFor(owner, { allowAnyIsolatedSeat: true }),
        box,
        idHashSecret,
      });
    if (op === "acceptCharter") {
      arg.version = string(arg.version || "", 20);
      requireValue(arg.agreed === true, "请先勾选同意《知己社区公约》。");
    }
    if (op === "creditFeedback") {
      requireValue(
        arg.kind === "fulfillment" &&
          Object.keys(arg).every((key) => ["kind", "caseId", "reason"].includes(key)),
        "请只填写本次履约事实，无需评分。",
      );
      const reason = string(arg.reason || "", 500);
      requireValue(reason.length > 0, "请填写履约事实。");
      return call(op, { kind: arg.kind, caseId: id(arg.caseId), reason });
    }
    if (op === "submitCreditAppeal") {
      id(arg.ledgerId);
      requireValue(string(arg.reason || "", 500).length > 0, "请填写申诉说明。");
    }
    if (op === "markSystemMessagesRead" && arg.id !== undefined && arg.id !== "") {
      id(arg.id);
    }
    if (op === "opsHome") {
      if (arg.status !== undefined && arg.status !== "")
        requireValue(
          ["pending", "approved", "returned", "rejected", "suspended"].includes(arg.status),
          "审核状态筛选无效。",
        );
      if (arg.brokerType !== undefined && arg.brokerType !== "")
        requireValue(["agency", "individual"].includes(arg.brokerType), "经纪人角色筛选无效。");
      if (arg.riskLevel !== undefined && arg.riskLevel !== "")
        requireValue(["low", "medium", "high"].includes(arg.riskLevel), "风险等级筛选无效。");
      if (arg.city !== undefined) string(arg.city, 30);
      if (arg.query !== undefined) string(arg.query, 60);
    }
    if (op === "opsBrokerDetail") id(arg.id);
    if (op === "opsBrokerMaterial") {
      id(arg.id);
      requireValue(brokerMaterialSlots.has(arg.slot), "证照类型无效。");
    }
    if (op === "opsListingEvidence") id(arg.id);
    if (op === "brokerMaterialIntent") {
      requireValue(brokerMaterialSlots.has(arg.slot), "证照类型无效。");
      requireValue(
        string(arg.name, 200).length > 0 &&
          Number.isInteger(arg.size) &&
          arg.size > 0 &&
          arg.size <= 10485760,
        "单份证照需要在 10MB 以内。",
      );
      requireValue(
        ["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(arg.mime),
        "证照支持 JPG、PNG、WebP 或 PDF 格式。",
      );
    }
    if (op === "brokerMaterialCommit") {
      id(arg.id);
      string(arg.fileId, 1000);
    }
    if (op === "brokerMaterialUrl") {
      id(arg.id);
    }
    if (op === "brokerOcrMaterial") {
      const slot = string(arg.slot || "", 40);
      requireValue(
        ["id_card_front", "id_card_back", "qualification_cert"].includes(slot),
        "当前证照类型不支持自动识别。",
      );
      const materialId = id(arg.materialId);
      const materials = await rpc(owner, "brokerMaterialResolve", {
        materialIds: { [slot]: materialId },
      });
      const v = await verificationFor(owner, {
        allowAnyIsolatedSeat: slot === "id_card_front" || slot === "id_card_back",
      });
      return v.ocrMaterial({ slot, file: materials[slot] });
    }
    if (op === "brokerVerifyStep") {
      const step = string(arg.step || "all", 20);
      requireValue(["identity", "qualification", "agency", "all"].includes(step), "核验步骤无效。");
      const rawMaterials = arg.materialIds || {};
      requireValue(
        rawMaterials && typeof rawMaterials === "object" && !Array.isArray(rawMaterials),
        "证照参数格式有误。",
      );
      const materialIds = {};
      for (const [slot, mid] of Object.entries(rawMaterials)) {
        if (!mid) continue;
        requireValue(brokerMaterialSlots.has(slot), "证照类型无效。");
        materialIds[slot] = id(mid);
      }
      const materials = Object.keys(materialIds).length
        ? await rpc(owner, "brokerMaterialResolve", { materialIds })
        : {};
      const useAccountKyc = arg.useAccountKyc === true;
      const accountKyc = useAccountKyc ? await rpc(owner, "identityStatus", {}) : null;
      return (await verificationFor(owner)).verifyStep(step, {
        brokerType: arg.brokerType === "agency" ? "agency" : "individual",
        useAccountKyc,
        accountKyc,
        name: string(arg.name || accountKyc?.verifiedName || "", 30),
        idNumber: string(arg.idNumber || "", 30).toUpperCase(),
        idCardValidUntil: string(arg.idCardValidUntil || accountKyc?.idCardValidUntil || "", 40),
        certType: string(arg.certType || "national_broker", 30),
        certNo: string(arg.certNo || "", 40),
        certValidUntil: string(arg.certValidUntil || "", 40),
        certQrUrl: string(arg.certQrUrl || "", 500),
        organization: string(arg.organization || "", 80),
        storeName: string(arg.storeName || "", 60),
        licenseCreditCode: string(arg.licenseCreditCode || "", 30).toUpperCase(),
        filingNo: string(arg.filingNo || "", 60),
        materials,
      });
    }
    if (op === "createAssistant")
      requireValue(roles.has(arg.role), "请选择买家、卖家或经纪人身份。");
    if (op === "send") {
      string(arg.text ?? "", 6000);
      requireValue(
        Array.isArray(arg.assets) && arg.assets.length <= 8,
        "每条消息最多添加 8 份素材。",
      );
      arg.assets.forEach(id);
    }
    if (["retryRun", "cancelRun"].includes(op)) id(arg.runId);
    if (op === "draft") string(arg.text, 6000);
    if (op === "preferences") {
      for (const key of Object.keys(arg))
        requireValue(
          ["lastAssistant", "appearance", "notifications"].includes(key),
          "未知的偏好设置。",
        );
      if (arg.lastAssistant) id(arg.lastAssistant);
      if (arg.appearance)
        requireValue(["light", "dark", "system"].includes(arg.appearance), "外观设置无效。");
      if (arg.notifications !== undefined)
        requireValue(typeof arg.notifications === "boolean", "通知设置无效。");
    }
    if (op === "saveMemory") requireValue(string(arg.text).length > 0, "请填写记忆。");
    if (["deleteMemory", "deleteConnection"].includes(op)) id(arg.id);
    if (op === "saveConnection") {
      if (arg.id) id(arg.id);
      requireValue(string(arg.label, 40).length > 0, "请填写连接名称。");
      requireValue(arg.settings && string(arg.settings.model, 120).length > 0, "请填写模型名称。");
      if (arg.settings.execution === "local") {
        requireValue(await call("runnerInfo", {}), "请先连接本机执行器。");
        const localRuntime = arg.settings.localRuntime || "openai-compatible";
        requireValue(["codex", "openai-compatible"].includes(localRuntime), "本机执行方式无效。");
        arg.settings = {
          execution: "local",
          localRuntime,
          baseUrl: "local",
          model: arg.settings.model,
        };
        arg.secret = box.seal("local-runner");
      } else {
        const contextWindow = arg.settings.contextWindow;
        const thinkingMode = arg.settings.thinkingMode;
        const reasoningEffort = arg.settings.reasoningEffort;
        const maxTokens = arg.settings.maxTokens;
        if (reasoningEffort !== undefined)
          requireValue(["low", "high", "max"].includes(reasoningEffort), "推理强度无效。");
        if (maxTokens !== undefined)
          requireValue(
            Number.isInteger(maxTokens) && maxTokens >= 1024 && maxTokens <= 65536,
            "输出容量需在1024到65536之间。",
          );
        requireValue(!(thinkingMode && reasoningEffort), "请使用模型支持的单一种推理设置。");
        if (contextWindow !== undefined)
          requireValue(
            Number.isInteger(contextWindow) && contextWindow >= 8192 && contextWindow <= 1048576,
            "上下文容量需在8192到1048576之间。",
          );
        if (thinkingMode !== undefined)
          requireValue(
            ["enabled", "disabled"].includes(thinkingMode),
            "请选择模型支持的思考模式。",
          );
        try {
          endpoint(string(arg.settings.baseUrl, 500));
        } catch (e) {
          throw new PublicError(e.message);
        }
        arg.settings = {
          execution: "cloud",
          baseUrl: arg.settings.baseUrl,
          model: arg.settings.model,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(thinkingMode !== undefined ? { thinkingMode } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
        };
      }
      requireValue(
        Array.isArray(arg.assistantIds) && arg.assistantIds.length <= 100,
        "请选择连接使用范围。",
      );
      arg.assistantIds.forEach(id);
      if (!arg.id) requireValue(string(arg.secret, 4096).length > 0, "请填写连接密钥。");
      if (arg.secret && arg.settings.execution !== "local")
        arg.secret = box.seal(string(arg.secret, 4096));
    }
    if (op === "assetIntent") {
      requireValue(
        string(arg.name, 200).length > 0 &&
          Number.isInteger(arg.size) &&
          arg.size > 0 &&
          arg.size <= 10485760,
        "单份素材需要在 10MB 以内。",
      );
      requireValue(
        [
          "image/jpeg",
          "image/png",
          "image/webp",
          "video/mp4",
          "application/pdf",
          "text/plain",
        ].includes(arg.mime),
        "暂时支持图片、MP4 视频、PDF 和文本。",
      );
    }
    if (op === "assetCommit") {
      id(arg.id);
      string(arg.fileId, 1000);
    }
    if (op === "assetUrl") {
      const state = await call("state", { assistantId: id(arg.assistantId) });
      const asset = state.assets.find((item) => item.id === id(arg.id) && item.file_id);
      requireValue(asset, "素材不属于这位知己。");
      if (asset.file_id.startsWith("cloud://")) return { url: await assetUrl(asset.file_id) };
      const slash = asset.file_id.indexOf("/");
      requireValue(slash > 0, "素材地址无效。");
      return { bucket: asset.file_id.slice(0, slash), path: asset.file_id.slice(slash + 1) };
    }
    if (op === "businessRead" || op === "business")
      await prepareBusiness(owner, op, arg, fingerprint);
    arg._fingerprint = fingerprint;
    const result = await call(op);
    if (defaultConnection && ["bootstrap", "createAssistant"].includes(op)) {
      await ensureDefaultConnection(owner);
      return rpc(
        owner,
        op === "bootstrap" ? "bootstrap" : "state",
        op === "bootstrap" ? {} : { assistantId: result.assistant.id },
      );
    }
    if (op === "businessRead" && arg.action === "listings" && arg.input._match?._tiered)
      result.result = explainMatches(splitListings(result.result), arg.input._match);
    if (op === "businessRead" && arg.channel === "catalog") {
      if (arg.action === "catalogSearch") explainMatches(result.result, arg.input);
      result.result.notice =
        "新房资料表示项目产品，二手房资料表示来源挂牌；具体价格、信息时效和交易状态需进一步核实。";
    }
    if (op === "send" || op === "retryRun")
      return execute(
        owner,
        arg.assistantId,
        result.runId,
        op === "send" && !arg.assets.length ? onReply : undefined,
      );
    if (agent && op === "business" && !result?.contactBlockId) {
      // The cloud entrypoint wakes durable journey jobs after the write. Only
      // standalone runtimes without a wake service have to drain inline.
      await agent.drain(owner);
      return { ...result, state: await call("state", { assistantId: arg.assistantId }) };
    }
    return result;
  }
  return {
    agent,
    async dispatch(...args) {
      const result = await dispatch(...args);
      if (result?.contactBlockId) {
        throw Object.assign(new PublicError("疑似包含联系方式，消息未发送。"), {
          contactBlockId: id(result.contactBlockId),
        });
      }
      const state = result?.state || result;
      if (state?.propertyCards?.items?.length && state.assistant?.role === "buyer") {
        const trip = chatRoute(state, localMetro());
        if (trip)
          state.propertyCards = {
            ...state.propertyCards,
            metroTarget: trip.end.name,
            metroMessageId: trip.messageId,
          };
      }
      return result;
    },
  };
}
module.exports = { createService, PublicError, parseReply, normalizeEvent };
