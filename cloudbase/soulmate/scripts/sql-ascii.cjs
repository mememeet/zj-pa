// Some console SQL submission paths transcode UTF-8 Chinese in function bodies.
// PostgreSQL E literals with Unicode escapes also work in PL/pgSQL RAISE statements.
function unicodeSql(sql) {
  let out = "",
    i = 0;
  const escapeUnicode = (text) =>
    [...text]
      .map((c) => {
        const n = c.codePointAt(0);
        return n > 127
          ? "\\" +
              (n > 0xffff
                ? `U${n.toString(16).padStart(8, "0")}`
                : `u${n.toString(16).padStart(4, "0")}`)
          : c;
      })
      .join("");
  while (i < sql.length) {
    if (sql.startsWith("--", i) || sql.startsWith("/*", i)) {
      const line = sql.startsWith("--", i),
        end = line ? sql.indexOf("\n", i) : sql.indexOf("*/", i + 2);
      const stop = end < 0 ? sql.length : end + (line ? 0 : 2);
      out += escapeUnicode(sql.slice(i, stop));
      i = stop;
      continue;
    }
    if (sql[i] !== "'") {
      out += sql[i++];
      continue;
    }
    const start = i++;
    while (i < sql.length) {
      if (sql[i] === "'") {
        if (sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        i++;
        break;
      }
      i++;
    }
    const literal = sql.slice(start, i);
    if (/[\u0080-\uffff]/.test(literal)) {
      if (/\bE$/i.test(out)) throw Error("Non-ASCII E literals require explicit handling");
      out += `E'${escapeUnicode(literal.slice(1, -1).replace(/\\/g, "\\\\"))}'`;
    } else out += literal;
  }
  if (/[\u0080-\uffff]/.test(out)) throw Error("Non-ASCII SQL identifiers need explicit quoting");
  return out;
}
module.exports = { unicodeSql };
