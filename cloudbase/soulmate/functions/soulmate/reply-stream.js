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
module.exports = { replyPrefix, replyStream };
