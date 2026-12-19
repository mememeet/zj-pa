import { useLingui } from "@lingui/react/macro";
import { Button, Input, OptionSelect, Textarea } from "@rakazo/ui-web";
import { LoaderCircle, Plus } from "lucide-react";
import { useState } from "react";
import type { ActionForm } from "./DetailPages";
import { Facts } from "./Facts";
import type { Bootstrap } from "./types";

export function SavedForm({
  form,
  initial,
  change,
  busy,
  submit,
}: {
  form: ActionForm;
  initial?: Record<string, string>;
  change: (values: Record<string, string>) => void;
  busy: boolean;
  submit: (values: Record<string, string>) => void;
}) {
  const { t } = useLingui();
  const [values, setValues] = useState<Record<string, string>>(
      initial || Object.fromEntries(form.fields.map((f) => [f.key, f.value || ""])),
    ),
    [consent, setConsent] = useState(false);
  const set = (key: string, value: string) =>
    setValues((all) => {
      const next = { ...all, [key]: value };
      change(
        Object.fromEntries(
          Object.entries(next).filter(
            ([k]) => k !== "secret" && k !== "verificationRef" && k !== "evidence_ref",
          ),
        ),
      );
      return next;
    });
  return (
    <form
      className="sm-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && (!form.consent || consent)) submit(values);
      }}
    >
      {form.fields
        .filter((f) => !f.when || values[f.when.key] === f.when.value)
        .map((f) => (
          <label key={f.key} htmlFor={`sm-field-${f.key}`}>
            {f.label}
            {f.options ? (
              <OptionSelect
                id={`sm-field-${f.key}`}
                value={values[f.key] || null}
                options={f.options}
                required={f.required}
                placeholder={t`请选择`}
                size="lg"
                onValueChange={(value) => set(f.key, value)}
              />
            ) : f.type === "textarea" ? (
              <Textarea
                id={`sm-field-${f.key}`}
                disabled={busy && !!form.submitLabel}
                value={values[f.key] || ""}
                required={f.required}
                maxLength={1000}
                rows={4}
                onChange={(event) => set(f.key, event.target.value)}
              />
            ) : (
              <Input
                id={`sm-field-${f.key}`}
                size="lg"
                type={f.type || "text"}
                autoComplete={f.type === "password" ? "new-password" : "off"}
                value={values[f.key] || ""}
                required={f.required}
                maxLength={f.type === "password" ? 4096 : 500}
                min={f.type === "number" ? 0 : undefined}
                step={f.type === "number" ? "any" : undefined}
                onChange={(event) => set(f.key, event.target.value)}
              />
            )}
          </label>
        ))}
      {form.consent && (
        <label className="sm-check">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            required
          />
          {form.consent}
        </label>
      )}
      <Button size="lg" type="submit" disabled={busy || (!!form.consent && !consent)}>
        {busy ? (
          <LoaderCircle className="sm-spin" />
        ) : form.key === "applyBroker" ? (
          t`提交审核`
        ) : (
          form.submitLabel || t`确认并保存`
        )}
      </Button>
    </form>
  );
}
export function Connections({
  boot,
  busy,
  form,
  update,
  done,
}: {
  boot: Bootstrap;
  busy: boolean;
  form: (f: ActionForm) => void;
  update: (b: Bootstrap) => void;
  done: () => void;
}) {
  const { t } = useLingui();
  const edit = (id?: string, local = false) => {
    const c = boot.connections.find((c) => c.id === id);
    local = local || c?.settings.execution === "local";
    form({
      key: id || "new-connection",
      title: c ? t`编辑连接` : t`添加模型连接`,
      fields: [
        { key: "label", label: t`连接名称`, value: c?.label, required: true },
        ...(!local
          ? [
              {
                key: "baseUrl",
                label: t`服务地址`,
                value: c?.settings.baseUrl,
                type: "url" as const,
                required: true,
              },
            ]
          : []),
        { key: "model", label: t`模型名称`, value: c?.settings.model, required: true },
        ...(!local
          ? [
              {
                key: "contextWindow",
                label: t`上下文容量（按模型支持填写）`,
                type: "number" as const,
                value: String(c?.settings.contextWindow || 16384),
              },
              {
                key: "thinkingMode",
                label: t`思考模式（需模型支持）`,
                value: c?.settings.thinkingMode || "default",
                options: [
                  { value: "default", label: t`使用模型默认值` },
                  { value: "disabled", label: t`关闭思考` },
                  { value: "enabled", label: t`开启思考` },
                ],
              },
            ]
          : []),
        ...(!local
          ? [
              {
                key: "secret",
                label: c ? t`新密钥（留空保留）` : t`连接密钥`,
                type: "password" as const,
                required: !c,
              },
            ]
          : []),
        {
          key: "scope",
          label: t`允许使用的AI助理`,
          options: [
            ...(c ? [{ value: "current", label: t`保留当前授权范围` }] : []),
            { value: "all", label: t`当前所有助理` },
            ...boot.assistants.map((a) => ({ value: a.id, label: a.name })),
          ],
          value: c ? "current" : "all",
          required: true,
        },
      ],
      submit: async (values, client) => {
        update(
          await client.call<Bootstrap>("saveConnection", {
            ...(id ? { id } : {}),
            label: values.label,
            settings: {
              execution: local ? "local" : "cloud",
              ...(local ? { localRuntime: c?.settings.localRuntime || "openai-compatible" } : {}),
              baseUrl: values.baseUrl,
              model: values.model,
              ...(!local && values.contextWindow
                ? { contextWindow: Number(values.contextWindow) }
                : {}),
              ...(!local && values.thinkingMode !== "default"
                ? { thinkingMode: values.thinkingMode }
                : {}),
            },
            secret: values.secret,
            assistantIds:
              values.scope === "current"
                ? c?.assistant_ids || []
                : values.scope === "all"
                  ? boot.assistants.map((a) => a.id)
                  : [values.scope],
          }),
        );
        done();
      },
    });
  };
  return (
    <>
      <p className="sm-muted">{t`选择可使用连接的助理。保存配置不会发起模型请求。`}</p>
      {boot.connections.map((c) => (
        <div className="sm-memory" key={c.id}>
          <h2>{c.label}</h2>
          <p>{c.settings.model}</p>
          <small>
            <Facts
              values={c.assistant_ids.map((id) => boot.assistants.find((a) => a.id === id)?.name)}
              empty={t`尚未授权助理`}
            />
          </small>
          <div className="sm-actions">
            <Button size="sm" variant="text" onClick={() => edit(c.id)}>{t`编辑`}</Button>
            <Button
              size="sm"
              variant="text"
              onClick={() =>
                form({
                  key: `delete:${c.id}`,
                  title: t`移除连接`,
                  fields: [],
                  consent: t`我确认移除此连接，已授权的助理将不能继续使用它。`,
                  submit: async (_values, client) => {
                    update(await client.call<Bootstrap>("deleteConnection", { id: c.id }));
                    done();
                  },
                })
              }
            >{t`移除`}</Button>
          </div>
        </div>
      ))}
      <Button variant="outline" size="lg" disabled={busy} onClick={() => edit()}>
        <Plus />
        {t`添加连接`}
      </Button>
      {boot.localRunner && (
        <Button
          variant="outline"
          size="lg"
          disabled={busy}
          onClick={() => edit(undefined, true)}
        >{t`使用已配对的本机模型`}</Button>
      )}
    </>
  );
}
export function Mortgage() {
  const { t } = useLingui();
  const [amount, setAmount] = useState(200),
    [years, setYears] = useState(30),
    [rate, setRate] = useState(3);
  const months = years * 12,
    r = rate / 1200,
    total = amount * 10000;
  const monthly =
    months > 0
      ? r === 0
        ? total / months
        : (total * r * (1 + r) ** months) / ((1 + r) ** months - 1)
      : 0;
  return (
    <>
      <div className="sm-form">
        <label htmlFor="sm-mortgage-amount">
          {t`贷款金额（万元）`}
          <Input
            type="number"
            min={0}
            id="sm-mortgage-amount"
            value={amount}
            onChange={(e) => setAmount(Math.max(0, Number(e.target.value)))}
          />
        </label>
        <label htmlFor="sm-mortgage-years">
          {t`贷款年限`}
          <Input
            type="number"
            min={1}
            max={40}
            id="sm-mortgage-years"
            value={years}
            onChange={(e) => setYears(Math.min(40, Math.max(1, Number(e.target.value))))}
          />
        </label>
        <label htmlFor="sm-mortgage-rate">
          {t`年利率（%）`}
          <Input
            type="number"
            min={0}
            step="0.01"
            id="sm-mortgage-rate"
            value={rate}
            onChange={(e) => setRate(Math.max(0, Number(e.target.value)))}
          />
        </label>
      </div>
      <div className="sm-detail-summary">
        <small>{t`等额本息，预计每月`}</small>
        <h2>
          {Number.isFinite(monthly) ? monthly.toFixed(2) : "—"} {t`元`}
        </h2>
      </div>
      <p className="sm-muted">{t`按你输入的固定利率试算，不含税费与其他费用。实际以贷款机构审批为准。`}</p>
    </>
  );
}
