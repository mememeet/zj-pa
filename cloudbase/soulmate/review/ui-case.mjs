// Visible UI acceptance only. No backend writes or model substitutes.
import { capture } from "./capture.mjs";

const title = "宝山悦光两居（正式模型联调）";
export async function openCase(page) {
  if (await page.evaluate(() => !!document.querySelector('[role="dialog"]')))
    await page.click('button[aria-label="关闭详情"]');
  await page.click(`loc=role:button[name*="${title}"]`);
}
export async function caseAction(page, role, action, values = {}, options = {}) {
  await openCase(page);
  await page.click(`loc=role:button[name="${action}"]`);
  for (const [key, value] of Object.entries(values)) {
    const selector = `#sm-field-${key}`;
    const tag = await page.evaluate((s) => document.querySelector(s)?.tagName, selector);
    const type = await page.evaluate((s) => document.querySelector(s)?.type, selector);
    if (type === "datetime-local") {
      await page.evaluate(
        ({ selector, value }) => {
          const input = document.querySelector(selector);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
            input,
            value,
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        },
        { selector, value: String(value) },
      );
    } else if (tag === "BUTTON") {
      await page.click(selector);
      await page.click(`loc=role:option[name="${value}"]`);
    } else await page.fill(selector, String(value));
  }
  if (await page.evaluate(() => !!document.querySelector('[role="dialog"] input[type="checkbox"]')))
    await page.click('[role="dialog"] input[type="checkbox"]');
  if (!(await page.evaluate(() => document.querySelector('[role="dialog"] form')?.checkValidity())))
    throw new Error("Acceptance form is incomplete; no request submitted");
  await capture(
    page,
    role,
    `${action}：核对并确认`,
    options.before || "由当前角色本人核对内容并提交。",
    options.metadata,
  );
  await page.click('[role="dialog"] button[type="submit"]');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), undefined, {
    timeout: 150000,
  });
  await openCase(page);
  await capture(
    page,
    role,
    `${action}：云端保存结果`,
    options.after || "操作返回成功，重新展开当前事项查看保存结果。",
    options.metadata,
  );
}
