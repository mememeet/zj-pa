import { marked } from "marked";
import { design } from "../design/tokens";

interface Token {
  type: string;
  text?: string;
  raw?: string;
  tokens?: Token[];
  href?: string;
  title?: string;
  lang?: string;
  depth?: number;
  ordered?: boolean;
  start?: number;
  items?: Token[];
  header?: { tokens: Token[] }[];
  rows?: { tokens: Token[] }[][];
}
export interface MarkdownPart {
  kind: "rich" | "code" | "table";
  html?: string;
  text?: string;
  language?: string;
  headers?: string[];
  rows?: string[][];
}
const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function markdown(text: string, theme: "light" | "dark" = "light") {
  const colors = design[theme],
    links: { label: string; url: string }[] = [];
  const inline = (tokens: Token[]): string =>
    tokens
      .map((token) => {
        const nested = token.tokens
          ? inline(token.tokens)
          : escapeHtml(token.text || token.raw || "");
        if (token.type === "strong") return `<strong>${nested}</strong>`;
        if (token.type === "em") return `<em>${nested}</em>`;
        if (token.type === "del") return `<del>${nested}</del>`;
        if (token.type === "codespan")
          return `<code style="font-family:monospace;background:${colors.secondary};padding:2px 4px;border-radius:4px;">${escapeHtml(token.text || "")}</code>`;
        if (token.type === "br") return "<br/>";
        if (token.type === "link") {
          if (
            token.href &&
            /^https:\/\//i.test(token.href) &&
            !links.some((l) => l.url === token.href)
          )
            links.push({ label: token.text || "查看来源", url: token.href });
          return `<span style="color:${colors.deep};text-decoration:underline;">${nested}</span>`;
        }
        if (token.type === "image") return escapeHtml(token.text || "图片");
        if (token.type === "html") return escapeHtml(token.raw || "");
        return nested;
      })
      .join("");
  const block = (tokens: Token[]): string =>
    tokens
      .map((token) => {
        if (token.type === "space") return "";
        if (token.type === "heading")
          return `<h${Math.min(token.depth || 2, 4)} style="font-size:${token.depth === 1 ? 22 : token.depth === 2 ? 20 : 17}px;line-height:1.45;margin:18px 0 10px;font-weight:650;">${inline(token.tokens || [])}</h${Math.min(token.depth || 2, 4)}>`;
        if (token.type === "paragraph")
          return `<p style="margin:0 0 12px;">${inline(token.tokens || [])}</p>`;
        if (token.type === "blockquote")
          return `<blockquote style="margin:16px 0;padding:4px 14px;border-left:3px solid ${colors.blue};color:${colors.muted};">${block(token.tokens || [])}</blockquote>`;
        if (token.type === "list") {
          const tag = token.ordered ? "ol" : "ul";
          return `<${tag} style="padding-left:22px;margin:10px 0 16px;">${(token.items || []).map((item) => `<li style="margin:5px 0;">${block(item.tokens || [])}</li>`).join("")}</${tag}>`;
        }
        if (token.type === "hr")
          return `<hr style="border:0;border-top:1px solid ${colors.line};margin:20px 0;"/>`;
        if (token.type === "code")
          return `<pre style="white-space:pre-wrap;">${escapeHtml(token.text || "")}</pre>`;
        if (token.type === "html") return escapeHtml(token.raw || "");
        return inline([token]);
      })
      .join("");
  const tokens = marked.lexer(text, { gfm: true, breaks: true }) as unknown as Token[];
  const parts: MarkdownPart[] = [];
  let pending: Token[] = [];
  const flush = () => {
    if (pending.length) {
      parts.push({ kind: "rich", html: block(pending) });
      pending = [];
    }
  };
  for (const token of tokens) {
    if (token.type === "code") {
      flush();
      parts.push({ kind: "code", text: token.text || "", language: token.lang || "text" });
    } else if (token.type === "table") {
      flush();
      parts.push({
        kind: "table",
        headers: token.header?.map((cell) => inline(cell.tokens)),
        rows: token.rows?.map((row) => row.map((cell) => inline(cell.tokens))),
      });
    } else pending.push(token);
  }
  flush();
  return { parts, links };
}
