const { sellerMandate } = require("../proposal");
async function brokerPolicy(call, owner, state, { text, broker: turn }) {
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
const bound = (value, max = 24000) => {
  const text = JSON.stringify(value);
  return text.length <= max ? value : { notice: "资料较长，请缩小范围后再读取。" };
};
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
  // Only compare when there is a single unambiguous home with a confirmed public asking price.
  // Never guess the first home among multiple homes, and never compare using netWan or unclassifiedWan.
  const drafts = (state.journeys?.drafts || []).filter((d) => !d.listing_id);
  const listings = (state.business?.list || []).filter(
    (l) => !l.corrected && (l.status === "published" || l.status === "pending"),
  );
  if (drafts.length + listings.length !== 1) return null;
  const draft = drafts[0];
  if (draft) {
    const askingWan = draft.body?.askingWan ?? (draft.body?.intake ? undefined : draft.body?.price);
    if (draft.body?.city && Number(askingWan) > 0) {
      return {
        draft: draft.id,
        revision: draft.revision,
        meta: {
          city: draft.body.city,
          area: draft.body.area,
          rooms: draft.body.rooms,
          askingWan: Number(askingWan),
        },
      };
    }
    return null;
  }
  const listing = listings[0];
  if (listing && listing.city && Number(listing.price_wan) > 0) {
    return {
      listing: listing.id,
      revision: listing.revision,
      meta: {
        city: listing.city,
        area: listing.area,
        rooms: listing.rooms,
        askingWan: Number(listing.price_wan),
      },
    };
  }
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

module.exports = { brokerPolicy, bound, isShowingQuestion, sellerCompareTarget, currentCaseData };
