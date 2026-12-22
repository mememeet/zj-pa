const summaryTopics = new Set([
  "requirements",
  "budget",
  "location",
  "commute",
  "properties",
  "appointment",
  "transaction",
  "materials",
  "service",
  "general",
]);
function parseReply(raw, level = 0) {
  const objects = [],
    starts = [];
  let quoted = false,
    escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (starts.length && quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (starts.length && c === '"') quoted = true;
    else if (c === "{") starts.push(i);
    else if (c === "}" && starts.length) objects.push(raw.slice(starts.pop(), i + 1));
  }
  const candidates = [
    raw,
    ...[...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse(),
    ...objects.reverse().slice(0, 12),
  ];
  for (const text of candidates) {
    let profile,
      home,
      current = text,
      title = "",
      summaryTopic = "",
      found = false;
    for (let depth = 0; depth < 5; depth++) {
      let value;
      try {
        value = JSON.parse(current);
      } catch {
        break;
      }
      if (typeof value === "string") {
        current = value;
        continue;
      }
      if (!value || typeof value.reply !== "string" || !value.reply.trim()) break;
      found = true;
      if (value.profile && typeof value.profile === "object") profile = value.profile;
      if (value.home && typeof value.home === "object") home = value.home;
      if (!summaryTopic && summaryTopics.has(value.summaryTopic)) summaryTopic = value.summaryTopic;
      if (!title && typeof value.title === "string") title = value.title.trim().slice(0, 24);
      current = value.reply.trim();
    }
    if (found) {
      const inner = level < 3 ? parseReply(current, level + 1) : { text: current, title: "" };
      return {
        text: inner.text.slice(0, 12000),
        title: title || inner.title,
        ...(profile || inner.profile ? { profile: profile || inner.profile } : {}),
        ...(home || inner.home ? { home: home || inner.home } : {}),
        ...(summaryTopic || inner.summaryTopic
          ? { summaryTopic: summaryTopic || inner.summaryTopic }
          : {}),
      };
    }
  }
  return { text: raw.slice(0, 12000), title: "" };
}
function readableReplyState(value) {
  if (!value || typeof value !== "object") return value;
  if (value.assistant && Array.isArray(value.messages)) {
    const messages = value.messages.map((m) => {
      if (m.kind !== "assistant") return m;
      const body = parseReply(m.body || "").text;
      return body === m.body ? m : { ...m, body };
    });
    return messages.some((m, i) => m !== value.messages[i]) ? { ...value, messages } : value;
  }
  if (value.state) {
    const state = readableReplyState(value.state);
    return state === value.state ? value : { ...value, state };
  }
  if (value.context?.state)
    return {
      ...value,
      context: { ...value.context, state: readableReplyState(value.context.state) },
    };
  return value;
}

// Stream only the leading reply string of an answer. Tool arguments, reasoning,
// extra JSON fields and unrecognised formats stay inside the executor.
function replyPrefix(value) {
  const start = /^\s*\{\s*"reply"\s*:\s*"/u.exec(value);
  if (!start) return "";
  const tail = value.slice(start[0].length);
  let end = 0;
  while (end < tail.length && tail[end] !== '"') {
    if (tail[end] === "\\") {
      const width = tail[end + 1] === "u" ? 6 : 2;
      if (end + width > tail.length) break;
      end += width;
    } else end++;
  }
  try {
    const text = JSON.parse(`"${tail.slice(0, end)}"`).trimStart();
    if (!text || text.startsWith("{") || text.startsWith("[")) return "";
    return text.replace(/[\uD800-\uDBFF]$/u, "").slice(0, 12000);
  } catch {
    return "";
  }
}

function replyStream(publish) {
  let raw = "",
    last = "",
    lastAt = 0;
  function send(text) {
    if (text === last) return;
    last = text;
    lastAt = Date.now();
    publish(text);
  }
  return {
    reset() {
      raw = "";
      send("");
    },
    append(delta) {
      if (raw.length > 48000) return;
      raw += delta;
      if (last && Date.now() - lastAt < 85) return;
      const text = replyPrefix(raw);
      if (text.length >= 6) send(text);
    },
  };
}

module.exports = { parseReply, readableReplyState, replyPrefix, replyStream };
