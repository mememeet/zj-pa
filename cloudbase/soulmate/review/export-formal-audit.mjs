// Import inside Ego; reads the authenticated SQL console and never writes business data.
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../evidence/2026-12-07-formal/", import.meta.url);
async function query(page, sql, marker) {
  await page.focus('textarea[aria-label^="Editor content"]');
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.paste(sql);
  await page.click('button:has-text("执行")');
  await page.waitForSelector("text=执行中...", { state: "hidden", timeout: 10000 });
  const raw = await page.evaluate(
    (marker) =>
      [...document.querySelectorAll("td")]
        .map((x) => (x.textContent || "").trim())
        .find((x) => (x.startsWith("{") || x.startsWith("[{")) && x.includes(marker)),
    marker,
  );
  if (!raw) throw Error("No SQL audit result");
  return JSON.parse(raw);
}
export async function exportAudit(page) {
  const previous = JSON.parse(await readFile(new URL("audit.json", root), "utf8"));
  const sql = await readFile("/private/tmp/soulmate-formal-audit.sql", "utf8");
  const audit = { ...previous, ...(await query(page, sql, '"workflow"')) };
  await writeFile(new URL("audit-query.sql", root), sql);
  await writeFile(new URL("audit.json", root), JSON.stringify(audit, null, 2));
  const list = audit.jobs.filter((x) => x.status === "completed").map((x) => x.id);
  if (!list.every((x) => /^[a-f0-9-]{36}$/.test(x))) throw Error("Invalid sample ids");
  const samples = await query(
    page,
    `SELECT jsonb_agg(jsonb_build_object('id',j.id,'role',a.role,'kind',j.kind,'createdAt',j.created_at,'finalText',(SELECT string_agg(p->>'text','') FROM jsonb_array_elements(j.checkpoint::jsonb->'messages'->-1->'content') p WHERE p->>'type'='text'),'receipts',(SELECT jsonb_agg(jsonb_build_object('tool',s.tool_name,'status',s.status,'requiresConfirmation',s.result->'requiresConfirmation','error',s.result->'error','notice',s.result->'notice','authorizedContext',CASE WHEN s.tool_name='read_authorized_context' THEN s.result->'authorizedContext' END)) FROM soulmate_web.tool_step s WHERE s.job_id=j.id))) AS language_samples FROM soulmate_web.agent_job j JOIN soulmate_web.assistant a ON a.id=j.assistant_id WHERE j.id IN (${list.map((x) => `'${x}'`).join(",")});`,
    '"finalText"',
  );
  await writeFile(new URL("language-samples.json", root), JSON.stringify(samples, null, 2));
  console.log({ jobs: audit.jobs.length, completed: list.length, languageSamples: samples.length });
}
