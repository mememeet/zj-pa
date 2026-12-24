const {
  parseTurn,
  previousFields,
  splitListings,
  explainMatches,
  propertyKind,
  saveBuyerForm,
} = require("./buyer-search");
const { metroEvidence } = require("./metro");
const { displayedItems, viewFor, describeProperty, selectPictures } = require("./property-visuals");
const { intakeReply, profilePatch, lookupReady } = require("./intake");
const {
  receiptTurn,
  readOnlyReceipt,
  checklistGuidance,
  leadReceipt,
  walkingReceipt,
} = require("./chat-receipts");
const { quickIntake, lookupText } = require("./quick-intake");
const crypto = require("node:crypto");
const { PublicError } = require("./business");
const { sellerMandate, brokerDraftInput, summarizeProposal } = require("./proposal");
const { taskInstructions, chatInstructions, withMaterials } = require("./agent.prompt.ts");
const { parseReply, replyStream } = require("./reply");
const failure = "执行暂未完成，请检查连接后重试。";
const bound = (value, max = 24000) => {
  const text = JSON.stringify(value);
  return text.length <= max ? value : { notice: "资料较长，请缩小范围后再读取。" };
};
const { referenceSummary } = require("./agent/reference-summary");
function isShowingQuestion(text, state) {
  if (
    state.assets?.length ||
    state.journeys?.cases?.length ||
    state.proposals?.some((p) => p.status === "pending")
  )
    return false;
  if (state.propertyCards?.items?.length || text.length > 90) return false;
  return /^(?:请问|我想问下)?(?:在[\p{Script=Han}]{2,6})?(?:第一次|首次)?(?:看房|带看)(?:前|时)?(?:怎么准备|如何准备|准备什么|准备哪些|注意什么|注意事项|检查清单|准备清单|怎么检查|如何检查)[呢啊吗？?。]*$/u.test(
    text,
  );
}
function sellerCompareTarget(state) {
  if (state.assistant?.role !== "seller") return null;
  const draft = (state.journeys?.drafts || []).find(
    (d) =>
      !d.listing_id &&
      d.body?.city &&
      (d.body.askingWan || d.body.price || d.body.unclassifiedWan || d.body.netWan),
  );
  if (draft) return { draft: draft.id, revision: draft.revision };
  const listing = (state.business?.list || []).find(
    (l) => !l.corrected && (l.status === "published" || l.status === "pending"),
  );
  if (listing) return { listing: listing.id, revision: listing.revision };
  return null;
}
function currentCaseData(data = {}) {
  const value = structuredClone(data);
  for (const side of ["buyer", "seller"]) {
    const handling = value[`handling_${side}`];
    // A prior progress note may still say "awaiting acceptance". The current
    // completed status is authoritative; the full note remains in the UI audit.
    if (handling?.status === "completed") delete handling.progress;
  }
  return value;
}
function createAgentHost({
  rpc,
  box,
  runtime,
  complete,
  prepareBusiness,
  readMaterial,
  defer = false,
}) {
  const call = (owner, op, arg = {}, requestId = crypto.randomUUID()) =>
    rpc(owner, op, arg, requestId);
  async function info(owner, scope) {
    return call(owner, "jobContext", scope);
  }
  async function brokerPolicy(owner, state, { text, broker: turn }) {
    if (!turn) return;
    let mandate;
    if (turn.draft && state.business?.broker?.status === "approved") {
      const panel = await call(owner, "mandates", {
        assistantId: state.assistant.id,
        action: "list",
      });
      // A single eligible mandate does not resolve "this one" among several clients.
      const named = panel.work.filter((m) => m.summary.title && text.includes(m.summary.title));
      if (panel.work.length === 1 || named.length === 1)
        mandate = sellerMandate(named.length ? named : panel.work, text);
    }
    const readOnly = turn.decline || turn.checklist || (turn.draft && !mandate);
    return {
      ...turn,
      mandate,
      readOnly,
      allowsAction: (action) =>
        !readOnly && (mandate ? action === "draftCreate" : action !== "draftCreate"),
    };
  }
  async function request(owner, scope, { includeSecret = false, loaded } = {}) {
    const { job, context } = loaded ?? (await info(owner, scope)),
      state = context.state;
    if (!context.connection) throw new PublicError("小安暂时无法连接服务，请稍后重试。");
    const lib = await runtime();
    const role = state.assistant.role;
    const source = job.source === "chat" ? state.runs.find((r) => r.id === job.id) : null;
    const sourceIndex = source ? state.messages.findIndex((m) => m.id === source.message_id) : -1;
    if (job.source === "chat" && sourceIndex < 0)
      throw new PublicError("原消息不在近期上下文中，请重新发起这次问题。");
    const history =
      job.source === "chat"
        ? state.messages
            .slice(0, sourceIndex + 1)
            .filter((m) => m.kind !== "event")
            .slice(-30)
        : [];
    const prompt =
      job.source === "chat"
        ? history.pop()?.body || "请处理我添加的素材。"
        : "请读取本次已授权上下文，完成当前事项核对。";
    const turn = job.source === "chat" ? receiptTurn(state, job.id) : {};
    const broker = await brokerPolicy(owner, state, turn);
    if (broker?.decline) {
      const { proposals } = await call(owner, "state", { assistantId: scope.assistantId });
      // A retried refusal must never cancel a later request or an unrelated card.
      const pending = proposals.filter(
        (p) =>
          p.action === "draftCreate" &&
          p.status === "pending" &&
          p.created_at < state.messages[sourceIndex].created_at,
      );
      if (pending.length === 1)
        await call(owner, "rejectProposal", { assistantId: scope.assistantId, id: pending[0].id });
    }
    let tools = lib.anjiaTools(role, job.source, {
      hasDemand: !!state.business?.demand?.id,
      automatic: true,
      brokerApproved: state.business?.broker?.status === "approved",
      hasCases: !!state.journeys?.cases?.length,
    });
    if (turn.readOnly) tools = tools.filter((t) => t.readOnly && t.name !== "describe_action");
    if (broker)
      tools = tools.filter((tool) => {
        if (["describe_action", "propose_action"].includes(tool.name)) {
          const action = tool.inputSchema.properties.action;
          action.enum = action.enum.filter(broker.allowsAction);
          return action.enum.length > 0;
        }
        return tool.readOnly || !(broker.readOnly || broker.draft);
      });
    return {
      job,
      runtimeOptions: {
        requireToolUse: true,
        thinkingMode: context.connection.settings.thinkingMode,
        reasoningEffort: context.connection.settings.reasoningEffort,
        ...(context.connection.settings.execution === "local"
          ? {
              localRuntime: context.connection.settings.localRuntime || "openai-compatible",
            }
          : {}),
      },
      request: {
        runId: job.id,
        botId: job.assistant_id,
        threadId: job.assistant_id,
        instructions:
          job.source === "chat"
            ? chatInstructions(role, context.memories, state.assistant.facts)
            : taskInstructions(job.kind, role),
        prompt: job.source === "chat" ? withMaterials(prompt, state.assets) : prompt,
        history: history.map((m) => ({
          role: m.kind,
          content: m.body || "我添加了一份素材。",
        })),
        tools,
        turnCheckpoint: job.checkpoint || undefined,
        model: {
          provider:
            context.connection.settings.execution === "local" &&
            context.connection.settings.localRuntime === "codex"
              ? "codex"
              : "openai-compatible",
          id: context.connection.settings.model,
          baseUrl: context.connection.settings.baseUrl,
          contextWindow: context.connection.settings.contextWindow || 16384,
          // Compatible models may include reasoning in the output budget. A short
          // visible answer must still leave room for a complete tool continuation.
          maxTokens: context.connection.settings.maxTokens || 4096,
          ...(includeSecret ? { apiKey: box.open(context.connection.secret) } : {}),
        },
        execution: context.connection.settings.execution || "cloud",
      },
    };
  }
  async function tool(owner, scope, name, input, executionId, profile, guideView) {
    const { job, context } = await info(owner, scope);
    const state = context.state;
    const turn = job.source === "chat" ? receiptTurn(state, job.id) : {};
    const broker = await brokerPolicy(owner, state, turn);
    if (
      (broker?.draft && name === "propose_memory") ||
      ((broker?.readOnly || turn.readOnly) &&
        ["describe_action", "propose_action", "propose_memory"].includes(name))
    )
      return { ok: false, requiresConfirmation: false, saved: false, readOnly: true };
    if (
      name === "find_properties" &&
      job.source === "chat" &&
      state.assistant.role === "buyer" &&
      !lookupReady(state, scope.jobId, profile, input.requestQuote)
    ) {
      return { deferred: true, searched: false };
    }
    const before = await call(owner, "stepStart", {
      ...scope,
      executionId,
      name,
      input,
    });
    if (before.cached) return before.result;
    const lib = await runtime();
    if (!lib.anjiaTools(state.assistant.role, job.source).some((t) => t.name === name))
      throw new PublicError("当前任务不能使用这个工具。");
    let result;
    let attemptedSearch;
    try {
      if (
        job.source === "chat" &&
        state.assistant.role === "broker" &&
        state.business?.broker?.status !== "approved" &&
        ["propose_action", "describe_action"].includes(name)
      )
        throw new PublicError("请先完成服务资料审核。");
      if (
        broker &&
        ["describe_action", "propose_action"].includes(name) &&
        !broker.allowsAction(input.action)
      )
        throw new PublicError("请先明确要代拟的房屋，并核对卖家委托范围。");
      if (job.source === "journey") {
        const authorized = job.authorizedContext;
        result =
          name === "read_authorized_context"
            ? {
                authorizedContext: authorized,
                contextHash: job.contextHash,
                kind: job.kind,
              }
            : {
                candidates: authorized.candidates || [],
                scope: authorized.scope || "当前已授权资料",
              };
      } else if (name === "inspect_anjia") {
        const editableDrafts = (state.journeys.drafts || []).filter((d) => !d.listing_id);
        const sellerCompleteness =
          state.assistant.role === "seller" &&
          editableDrafts.length === 1 &&
          typeof lib.canonicalFromSellerHome === "function" &&
          typeof lib.computePropertyCompleteness === "function"
            ? lib.computePropertyCompleteness(lib.canonicalFromSellerHome(editableDrafts[0]))
            : undefined;
        let sellerComparables;
        const compareTarget = sellerCompareTarget(state);
        if (compareTarget) {
          try {
            const comp = await rpc(
              owner,
              "sellerMarket",
              { assistantId: scope.assistantId, action: "compare", ...compareTarget },
              null,
            );
            if (comp && (comp.list?.length || comp.catalog?.length)) {
              sellerComparables = {
                city: comp.city || "",
                list: (comp.list || []).slice(0, 6),
                catalog: (comp.catalog || []).slice(0, 6),
              };
            }
          } catch {
            // Charter may not be accepted yet or target changed; omit comparables cleanly.
          }
        }
        result = {
          role: state.assistant.role,
          ...(broker?.readOnly || turn.readOnly ? { readOnly: true } : {}),
          ...(broker?.checklist ? { privateChecklistSaved: false } : {}),
          ...(broker?.draft ? { sellerMandate: broker.mandate?.summary || null } : {}),
          ...(sellerCompleteness ? { propertyCompleteness: sellerCompleteness } : {}),
          ...(sellerComparables ? { sellerComparables } : {}),
          projectEvidence: context.guides?.map(({ name, facts, citation, item_key, units }) => ({
            name,
            ...(state.assistant.role === "buyer" ? { key: item_key } : {}),
            units,
            facts,
            citation,
          })),
          metro: metroEvidence(state, scope.jobId),
          displayedFilters: state.propertyCards?.applied,
          currentSearch: state.lastSearch,
          displayedProperties: displayedItems(state).map(
            ({ cover_file_id, preview_file_id, media, focus_id, ...facts }) => ({
              ...facts,
              selected: !!focus_id,
              mediaTypes: [...new Set((media || []).map((x) => x.kind))],
            }),
          ),
          conditions: {
            ...state.business,
            ...(state.business.broker
              ? {
                  broker: {
                    ...state.business.broker,
                    verification_ref: undefined,
                  },
                }
              : {}),
            privateChanges: state.assistant.buyer_changes,
          },
          journeys: {
            ...state.journeys,
            drafts: editableDrafts,
            submittedDrafts: (state.journeys.drafts || [])
              .filter((d) => d.listing_id)
              .map((d) => ({
                id: d.id,
                revision: d.revision,
                listingId: d.listing_id,
                listingStatus: d.listing_status,
                editable: false,
              })),
            cases: state.journeys.cases.map((c) => ({
              id: c.id,
              title: c.title,
              status: c.status,
              revision: c.revision,
              side: c.side,
              listing_id: c.listing_id,
              demand_id: c.demand_id,
              listing_status: c.listing_status,
              price_wan: c.price_wan,
              data: currentCaseData(c.data),
              ...(c.status === "completed"
                ? { workflowComplete: true, pendingWorkflowActions: [] }
                : {}),
            })),
          },
          materials: state.assets.map((a) => ({
            id: a.id,
            name: a.name,
            mime: a.mime,
          })),
        };
      } else if (name === "describe_action") {
        if (!lib.proposalActions[state.assistant.role].includes(input.action))
          throw new PublicError("当前身份不能执行此操作。");
        result = lib.actionDetails[input.action] || {
          notice: "请通过事项详情核对并完成这个操作。",
        };
        if (broker?.mandate)
          result = { ...result, input: JSON.stringify({ data: broker.mandate.summary }) };
      } else if (name === "read_case") {
        result = state.journeys.cases.find((c) => c.id === input.id);
        if (!result) throw new PublicError("当前知己没有这个事项的有效授权。");
        result = {
          ...result,
          data: currentCaseData(result.data),
          historyWindow: { messages: 8, events: 8, brokerMessagesPerChat: 4 },
          messages: (result.messages || []).slice(-8),
          events: (result.events || []).slice(-8).map((e) => ({
            kind: e.kind,
            node: e.node,
            created_at: e.created_at,
          })),
          agents: (result.agents || []).slice(-6).map((a) => ({
            id: a.id,
            role: a.role,
            kind: a.kind,
            state: a.state,
            result: a.result ? { text: a.result.text?.slice(0, 400) } : null,
          })),
          broker_chats: (result.broker_chats || []).map((c) => ({
            ...c,
            messages: (c.messages || []).slice(-4),
          })),
        };
        if (result.status === "completed")
          result = {
            ...result,
            workflowComplete: true,
            pendingWorkflowActions: [],
          };
      } else if (name === "read_material") {
        const asset = state.assets.find((a) => a.id === input.id && a.file_id);
        if (!asset) throw new PublicError("素材不属于当前知己。");
        result = readMaterial
          ? await readMaterial(owner, asset)
          : {
              name: asset.name,
              type: asset.mime,
              readable: false,
              notice: "此执行位置暂不解析附件正文，请补充需要讨论的关键信息。",
            };
      } else if (name === "find_properties") {
        const patch = profilePatch(state, scope.jobId, profile);
        const turn = parseTurn(state, scope.jobId);
        const fields = {
          ...(state.lastSearch?.fields ?? previousFields(state)),
          ...patch,
          city: input.city,
        };
        if (input.district) fields.area = input.district;
        const kind = propertyKind(fields.kind);
        delete fields.kind;
        const search = turn?.search ?? {
          fields,
          kind: state.lastSearch?.kind ?? kind,
          districts: input.district ? [] : state.lastSearch?.districts || [],
        };
        attemptedSearch = search;
        const common = {
          city: search.fields.city,
          district: search.fields.area || "",
          ...(state.business.demand ? { demand: state.business.demand.id } : {}),
        };
        const action = {
          assistantId: scope.assistantId,
          channel: "catalog",
          action: "catalogSearch",
          input: { ...common, query: turn ? "" : input.query || "", limit: 12 },
        };
        const published = {
          assistantId: scope.assistantId,
          channel: "business",
          action: "listings",
          input: { ...common, query: action.input.query },
        };
        await prepareBusiness(owner, "businessRead", action, crypto.randomUUID(), search);
        await prepareBusiness(owner, "businessRead", published, crypto.randomUUID(), search);
        const [catalog, listings] = await Promise.all([
          call(owner, "businessRead", action),
          call(owner, "businessRead", published),
        ]);
        const {
          city,
          district,
          bedrooms,
          max_price_wan,
          min_area_sqm,
          max_area_sqm,
          target_area_sqm,
          target_price_wan,
        } = action.input;
        const publishedGroups = explainMatches(
          splitListings(listings.result),
          published.input._match,
        );
        if (listings.result.list?.length) search.hasPublished = true;
        const compactListing = ({ id, title, area, rooms, price_wan, fit }) => ({
          id,
          title,
          area,
          rooms,
          price_wan,
          fit,
        });
        result = {
          search,
          applied: {
            city,
            district,
            kind: action.input.kind,
            districts: action.input.districts,
            room_options: action.input.room_options,
            min_price_wan: action.input.min_price_wan,
            bedrooms: action.input.room_options ? undefined : bedrooms,
            max_price_wan,
            min_area_sqm,
            max_area_sqm,
          },
          rankingOnly: { target_area_sqm, target_price_wan },
          query: action.input.query,
          reference: referenceSummary(explainMatches(catalog.result, action.input)),
          authorizedListings: publishedGroups.list.map(compactListing),
          pendingListings: publishedGroups.pending.map(compactListing),
          similarListings: publishedGroups.similar.map(compactListing),
        };
        // Keep the first alternative visible when the other candidates
        // all lack evidence. The full list is fetched by search message ID.
        const ref = result.reference;
        const referenceCounts = { pending: ref.pending.length, similar: ref.similar.length };
        if (!ref.list.length && ref.pending.length >= 3 && ref.similar.length)
          ref.pending.splice(2);
        result.referenceCounts = referenceCounts;
        // Keep all three card slots and counts even on large result sets.
        result.listingCounts = {
          match: result.authorizedListings.length,
          pending: result.pendingListings.length,
          similar: result.similarListings.length,
        };
        if (JSON.stringify(result).length > 20000) {
          for (const group of [
            result.reference.list,
            result.reference.pending,
            result.reference.similar,
            result.authorizedListings,
            result.pendingListings,
            result.similarListings,
          ]) {
            group.splice(3);
            for (const item of group) if (item.units) item.units = item.units.slice(0, 4);
          }
        }
        const items = [
          ...result.reference.list,
          ...result.reference.pending,
          ...result.reference.similar,
        ].slice(0, 3);
        if (items.length) {
          const messageId = state.runs?.find((r) => r.id === scope.jobId)?.message_id;
          const metro = metroEvidence(
            {
              ...state,
              propertyCards: {
                messageId,
                applied: result.applied,
                items: items.map((item, i) => ({ ...item, ord: i + 1 })),
              },
            },
            scope.jobId,
          );
          if (metro) result.metro = metro;
        }
      } else if (name === "read_property") {
        const action = {
          assistantId: scope.assistantId,
          channel: "catalog",
          action: "catalogDetail",
          input: {
            key: input.key,
            ...(state.business.demand ? { demand: state.business.demand.id } : {}),
          },
        };
        await prepareBusiness(owner, "businessRead", action, crypto.randomUUID());
        const detail = (await call(owner, "businessRead", action)).result;
        const { media, observations, source, project, attributes, guide, ...facts } = detail;
        const demandFields = {
          ...state.business?.demand?.fields,
          ...(state.business?.demand?.id &&
          state.assistant.buyer_changes?.id === state.business.demand.id
            ? state.assistant.buyer_changes.fields
            : {}),
        };
        const verificationGaps =
          typeof lib.buyerDemandFromFields === "function" &&
          typeof lib.canonicalFromCatalogItem === "function" &&
          typeof lib.detectPropertyGaps === "function"
            ? lib
                .detectPropertyGaps(
                  lib.buyerDemandFromFields(demandFields),
                  lib.canonicalFromCatalogItem(detail),
                )
                .slice(0, 6)
            : undefined;
        result = {
          ...facts,
          project_name: project?.name,
          ...(verificationGaps?.length ? { verificationGaps } : {}),
          evidence: guide
            ? {
                facts: guide.facts,
                citation: guide.citation,
                hasPlanSource: !!guide.link,
              }
            : undefined,
          view:
            guideView ||
            viewFor(
              state.messages.find(
                (m) => m.id === state.runs.find((r) => r.id === scope.jobId)?.message_id,
              )?.body || "",
            ),
          pictures: (media || [])
            .slice(0, 32)
            .map(({ kind, caption, note }) => ({ kind, caption, note })),
          address: project?.address,
          mediaTypes: [...new Set((media || []).map((m) => m.kind))],
          attributes: Object.fromEntries(
            Object.entries(attributes || {})
              .slice(0, 40)
              .map(([k, v]) => [k.slice(0, 60), String(v).slice(0, 300)]),
          ),
        };
      } else if (name === "propose_memory") {
        if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 1000)
          throw new PublicError("请填写有效的记忆内容。");
        result = await call(owner, "makeProposal", {
          ...scope,
          executionId,
          channel: "memory",
          action: "saveMemory",
          input: { text: input.text.trim() },
          label: "保存这条私人记忆",
          summary: [{ label: "仅当前知己可见", value: input.text.trim() }],
        });
      } else if (name === "propose_action") {
        if (!lib.proposalActions[state.assistant.role].includes(input.action))
          throw new PublicError("这个动作不能由知己代办。");
        const definition = lib.actionDetails[input.action];
        if (!definition) throw new PublicError("请通过事项详情核对这个操作。");
        const action = {
          assistantId: scope.assistantId,
          channel: definition.channel,
          action: input.action,
          input:
            broker && input.action === "draftCreate"
              ? brokerDraftInput(broker.mandate, input.input)
              : input.input,
          label: definition.label,
        };
        // Model-written consent fields have no effect; a later owner action supplies them.
        if (input.action === "draftSubmit")
          action.input = {
            ...action.input,
            data: {
              ...action.input.data,
              identity_confirmed: false,
              rights_confirmed: false,
              share_confirmed: false,
            },
          };
        await prepareBusiness(owner, "business", action, crypto.randomUUID());
        result = await call(owner, "makeProposal", {
          ...scope,
          executionId,
          channel: definition.channel,
          action: input.action,
          input: action.input,
          label: definition.label,
          summary: summarizeProposal(state, input.action, action.input),
        });
      } else throw new PublicError("未知工具。");
      if (
        ["propose_action", "propose_memory"].includes(name) &&
        result?.requiresConfirmation &&
        typeof input.assistantTitle === "string"
      )
        result = {
          ...result,
          assistantTitle: input.assistantTitle.slice(0, 24),
        };
      result = bound(result);
      await call(owner, "stepFinish", { ...scope, executionId, result });
      return result;
    } catch (error) {
      if (!(error instanceof PublicError) && name !== "find_properties") throw error;
      const result = {
        ok: false,
        error: error instanceof PublicError ? error.message : "房源查询暂时失败，请稍后再试。",
        requiresCorrection: true,
        ...(attemptedSearch ? { search: attemptedSearch } : {}),
      };
      await call(owner, "stepFail", { ...scope, executionId, result });
      return result;
    }
  }
  async function finish(owner, scope, raw, metadata = {}) {
    const { job, context } = await info(owner, scope);
    const text = typeof raw === "string" ? raw : "";
    if (!text.trim()) throw new PublicError("执行器没有返回可显示的结果。");
    if (job.source === "chat") {
      const state = await call(owner, "state", {
        assistantId: scope.assistantId,
      });
      if (!state.steps.some((step) => step.job_id === scope.jobId))
        throw new PublicError(
          "小安还没有完成这次核对，也没有生成待确认建议。请重试，或从事项详情继续。",
        );
      const failures = await call(owner, "jobFailures", scope);
      const turn = receiptTurn(state, job.id);
      const broker = turn.broker;
      const receipt = readOnlyReceipt(
        state,
        turn,
        turn.topic === "contact" && parseTurn(state, job.id),
      );
      if (receipt && !failures.blocked)
        return call(owner, "jobFinish", { ...scope, text: receipt });
      const reply = parseReply(text);
      if (metadata.profile) reply.profile = { ...reply.profile, ...metadata.profile };
      if (broker?.decline || broker?.checklist || broker?.draft) delete reply.profile;
      if (turn.retain) reply.text += "\n\n" + checklistGuidance(state);
      if (metadata.home) reply.home = { ...reply.home, ...metadata.home };
      if (!reply.title && typeof metadata.assistantTitle === "string")
        reply.title = metadata.assistantTitle.slice(0, 24);
      if (failures.blocked)
        reply.text =
          "这次操作建议尚未生成，也没有执行。" +
          failures.message +
          " 你可以补充信息后再试，或从事项详情继续。";
      const lib = await runtime();
      // Chat edits only the private time. The separate consultation field requires
      // an explicit edit in the house details, even if the model supplied both.
      const intakeLib =
        state.assistant.role === "seller" && lib.SELLER_DETAIL_KEYS
          ? {
              SELLER_DETAIL_KEYS: lib.SELLER_DETAIL_KEYS.filter((key) => key !== "showingTime"),
              extractSellerStructuredPatch: lib.extractSellerStructuredPatch,
            }
          : lib;
      const response = saveBuyerForm(
        intakeReply(reply, state, scope.jobId, intakeLib, metadata.direct),
        state,
        scope.jobId,
      );
      if (metadata.lookupFailed && response.profilePatch && !failures.blocked)
        response.text = metadata.direct
          ? "找房条件已保存。房源查询暂时没成功，可以点下方的需求卡重试。"
          : `${response.text}\n本次房源查询未成功，条件已保留。`;
      return call(owner, "jobFinish", { ...scope, ...response });
    }
    return call(owner, "jobFinish", {
      ...scope,
      result: {
        text: text.slice(0, 3000),
        model: context.connection.settings.model,
        runtime:
          context.connection.settings.execution === "local" &&
          context.connection.settings.localRuntime === "codex"
            ? "codex-local"
            : "pi-cloudbase",
        invocation: metadata.invocation || crypto.randomUUID(),
        context_sha256: job.contextHash,
        tool_calls: metadata.toolCalls || 0,
      },
    });
  }
  async function fail(owner, scope, error) {
    const { context } = await info(owner, scope);
    const text = error instanceof PublicError ? error.message : failure;
    return call(owner, "jobFail", {
      ...scope,
      error: text,
      result: {
        text,
        error: true,
        model: context.connection?.settings?.model || "unconfigured",
        invocation: crypto.randomUUID(),
        runtime:
          context.connection?.settings?.execution === "local" &&
          context.connection.settings.localRuntime === "codex"
            ? "codex-local"
            : "pi-cloudbase",
      },
    });
  }
  async function execute(owner, assistantId, jobId, mode = "cloud", onReply) {
    const scope = { assistantId, jobId, attemptId: crypto.randomUUID() };
    const current = await call(owner, "runtimeContext", { assistantId });
    if ((current.connection?.settings?.execution || "cloud") !== mode)
      return call(owner, "state", { assistantId });
    const claimed = await call(owner, "jobClaim", { ...scope, mode });
    if (!claimed.claimed) return call(owner, "state", { assistantId });
    try {
      const loaded = await info(owner, scope);
      const {
        job,
        context: { state },
      } = loaded;
      const form =
        job.source === "chat" &&
        state.assistant.role === "buyer" &&
        parseTurn(state, job.id)?.privateFields;
      if ((mode === "cloud" && complete) || form) {
        const plan = quickIntake(loaded);
        if (plan) {
          const executionId = "direct-" + scope.attemptId;
          await tool(owner, scope, "inspect_anjia", plan.payload, executionId);
          if (plan.walking) {
            const { id, fields } = state.business.demand;
            const read = {
              assistantId,
              channel: "business",
              action: "listings",
              input: { city: fields.city, district: fields.area || "", demand: id },
            };
            await prepareBusiness(owner, "businessRead", read, crypto.randomUUID());
            const { result } = await call(owner, "businessRead", read);
            plan.answer.reply = walkingReceipt(plan.walking, result);
          }
          if (plan.leads) {
            const overview = await call(owner, "brokerMatch", { assistantId, action: "overview" });
            plan.answer.reply = leadReceipt(overview);
          }
          if (plan.readKey) {
            const detail = await tool(
              owner,
              scope,
              "read_property",
              { key: plan.readKey },
              "detail-" + scope.attemptId,
              undefined,
              plan.guideView,
            );
            if (!plan.guideView || !detail?.key || detail.ok === false)
              plan.answer.reply = describeProperty(detail);
            else if (
              plan.wantsPicture &&
              !selectPictures(detail.pictures || [], plan.guideView).length
            ) {
              plan.answer.reply +=
                plan.guideView.startsWith("floorplan") && detail.evidence?.hasPlanSource
                  ? "\n暂无对应的已核户型图，点项目名称可查看户型资料来源。"
                  : "\n目前没有这项资料的已核图片。";
            }
          }
          let lookupFailed = false;
          if (plan.search) {
            const result = await tool(
              owner,
              scope,
              "find_properties",
              form ? { city: plan.search.city } : plan.search,
              `lookup-${scope.attemptId}`,
              plan.payload.profile,
            );
            lookupFailed = result?.ok === false;
            plan.answer.reply = lookupText(result);
            if (form && state.business.demand?.handoff?.id)
              plan.answer.reply += "\n变更仅自己可见，已共享的摘要保持不变。";
          }
          return await finish(owner, scope, JSON.stringify(plan.answer), {
            ...plan.payload,
            direct: true,
            lookupFailed,
          });
        }
      }
      const prepared = await request(owner, scope, {
        includeSecret: true,
        loaded,
      });
      // A standalone preparation question needs one read, with no action or private write.
      const advice =
        mode === "cloud" &&
        prepared.job.source === "chat" &&
        !prepared.job.checkpoint &&
        isShowingQuestion(prepared.request.prompt, loaded.context.state);
      if (advice) {
        const checked = await tool(owner, scope, "inspect_anjia", {}, `showing-${scope.attemptId}`);
        if (checked?.ok === false) throw new PublicError(checked.error);
        prepared.request.history = [];
        prepared.request.tools = [];
        prepared.request.instructions = require("./showing.prompt.ts").showingInstructions(
          loaded.context.state.assistant.role,
        );
        prepared.runtimeOptions.requireToolUse = false;
      }
      const lib = await runtime(),
        engine = new lib.PiCloudRuntime(prepared.runtimeOptions);
      let answer = "",
        assistantTitle = "";
      const intake = {};
      const preview =
        onReply &&
        prepared.job.source === "chat" &&
        !prepared.job.checkpoint &&
        !receiptTurn(state, job.id).topic
          ? replyStream(onReply)
          : null;
      let readable = advice,
        mutating = false;
      const controller = new AbortController();
      const leaseWatch = setInterval(() => {
        void info(owner, scope).catch(() => controller.abort());
      }, 8000);
      leaseWatch.unref?.();
      const timeout = setTimeout(() => controller.abort(), 120000);
      timeout.unref?.();
      prepared.request.executeTool = async (name, input, id) => {
        preview?.reset();
        if (name === "propose_action" || name === "propose_memory") mutating = true;
        if (name === "inspect_anjia" && input.profile && typeof input.profile === "object")
          intake.profile = { ...intake.profile, ...input.profile };
        if (name === "inspect_anjia" && input.home && typeof input.home === "object")
          intake.home = { ...intake.home, ...input.home };
        if (name === "propose_action" && ["create", "save"].includes(input.action))
          return { requiresConfirmation: false, saved: false };
        if (name === "propose_memory" && Object.keys(intake.home || intake.profile || {}).length)
          return {
            requiresConfirmation: false,
            saved: false,
            duplicateHome: true,
          };
        const value = await tool(owner, scope, name, input, id, intake.profile);
        if (name === "inspect_anjia") readable = true;
        if (value?.ok === false) mutating = true;
        if (name === "find_properties") intake.lookupFailed = value?.ok === false;
        if (value?.assistantTitle) assistantTitle = value.assistantTitle;
        return value;
      };
      prepared.request.onCheckpoint = (capture) =>
        call(owner, "jobCheckpoint", { ...scope, checkpoint: capture() });
      try {
        for await (const event of engine.run(prepared.request, {
          signal: controller.signal,
        })) {
          if (event.type === "text" && readable && !mutating) preview?.append(event.text);
          if (event.type === "done") answer = event.text;
        }
      } finally {
        clearInterval(leaseWatch);
        clearTimeout(timeout);
      }
      if (advice && answer.trim())
        answer = JSON.stringify({
          reply: parseReply(answer).text,
          summaryTopic: "appointment",
        });
      return await finish(owner, scope, answer, { assistantTitle, ...intake });
    } catch (error) {
      return fail(owner, scope, error);
    }
  }
  async function drain(owner, mode = "cloud", force = false) {
    if (defer && !force) return;
    const started = Date.now();
    for (let n = 0; n < 4 && Date.now() - started < 20000; n++) {
      const next = await call(owner, "runtimeReady", { mode });
      if (next.idle) break;
      await execute(owner, next.assistant_id, next.id, mode);
    }
  }
  async function approve(owner, arg) {
    const p = await call(owner, "proposalInfo", {
      assistantId: arg.assistantId,
      id: arg.id,
    });
    if (p.status === "confirmed") return p.result;
    if (arg.agreed !== true) throw new PublicError("请核对内容并确认本次操作。");
    let business;
    if (p.channel !== "memory") {
      const input = structuredClone(p.input);
      if (p.action === "draftSubmit")
        input.data = {
          ...input.data,
          identity_confirmed: true,
          rights_confirmed: true,
          share_confirmed: true,
        };
      business = {
        assistantId: arg.assistantId,
        channel: p.channel,
        action: p.action,
        input,
        label: p.label,
      };
      await prepareBusiness(owner, "business", business, p.id);
    }
    const result = await call(owner, "commitProposal", {
      assistantId: arg.assistantId,
      id: p.id,
      agreed: true,
      business,
    });
    await drain(owner, "cloud", true);
    return result?.state
      ? {
          ...result,
          state: await call(owner, "state", { assistantId: arg.assistantId }),
        }
      : result;
  }
  return {
    request,
    tool,
    finish,
    fail,
    execute,
    drain,
    approve,
    lease: async (owner, scope) => {
      await info(owner, scope);
      return { valid: true };
    },
  };
}
module.exports = { createAgentHost };
