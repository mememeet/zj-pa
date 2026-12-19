import { useLingui } from "@lingui/react/macro";
import type { SelectOption } from "@rakazo/ui-web";
import { Button, OptionSelect } from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import { call } from "./client";
import { Facts } from "./Facts";
import { useCloudAction } from "./use-cloud-action";

interface Desk {
  id: string;
  project_key: string;
  agency: string;
  label: string;
  available: boolean;
  disabled_at: string | null;
}

interface Offer {
  id: string;
  project_key: string;
  source: { project: string; product: string; city: string; district: string; asOf: string };
  phase: string;
  layout: string;
  sale_batch: string;
  area_sqm: number;
  total_wan: number;
  scope: string;
  authority_ref: string;
  sale_proof: string;
  price_basis: string;
  channel: string;
  desk_id: string;
  agency: string;
  updater: string;
  timeout_minutes: number;
  valid_from: string;
  valid_until: string;
  sale_until: string;
  review_ref?: string;
  approved_at: string | null;
  stopped_at: string | null;
  available: boolean;
}

interface Inquiry {
  id: string;
  revision: number;
  deskId: string;
  offerId: string;
  project: string;
  phase: string;
  layout: string;
  receiver: string;
  agency: string;
  state: string;
  channel: string;
  updater: string;
  receivedAt?: string;
  consentedAt?: string;
  submittedAt?: string;
  acknowledgedAt?: string;
  visitAt?: string;
  arrivedAt?: string;
  shownAt?: string;
  timedOut: boolean;
  available: boolean;
  createdAt: string;
  receipt?: string;
  settlementRef?: string;
  outcome?: string;
  conflict?: string;
  actions: string[];
}

interface Ledger {
  products: {
    itemKey: string;
    projectKey: string;
    project: string;
    product: string;
    city: string;
    district: string;
  }[];
  receivers: { bot: string; agency: string; label: string; city: string }[];
  desks: Desk[];
  offers: Offer[];
  cases: Inquiry[];
}

function time(value?: string) {
  return value
    ? new Date(Date.parse(value) + 8 * 3600000).toISOString().replace("T", " ").slice(0, 16)
    : "—";
}

function AssignmentSelect({
  id,
  name,
  label,
  options,
}: {
  id: string;
  name: "receiver" | "deskId";
  label: string;
  options: SelectOption<string>[];
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<string | null>(null);
  const value = options.some((o) => o.value === selected) ? selected : null;
  return (
    <>
      <OptionSelect
        id={id}
        aria-label={label}
        options={options}
        value={value}
        onValueChange={setSelected}
        placeholder={t`请选择`}
        required
      />
      <input type="hidden" name={name} value={value ?? ""} />
    </>
  );
}

export function NewHomeAdmin({ refresh }: { refresh: number }) {
  const { t } = useLingui();
  const [data, setData] = useState<Ledger>();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [selected, setSelected] = useState("");
  const action = useCloudAction("new-home-admin", setError);
  useEffect(() => {
    let active = true;
    setError("");
    setData(undefined);
    void call<Ledger>("newHome", { action: "ops" }).then(
      (value) => {
        if (active) setData(value);
      },
      (e) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [refresh]);

  const write = (name: string, args: Record<string, unknown>) => {
    setError("");
    setSuccess("");
    action.run(async (client) => {
      await client.call("newHome", { action: name, agreed: true, ...args });
      setData(await client.call<Ledger>("newHome", { action: "ops" }));
      setSuccess(t`新房台账已更新`);
    });
  };
  if (!data) return <p role="status">{error || t`正在核对新房接待记录…`}</p>;
  const product = data.products.find((p) => p.itemKey === selected) || data.products[0];
  const staff = data.receivers.filter((p) => p.city === product?.city);
  const desks = data.desks.filter((d) => d.project_key === product?.projectKey && d.available);
  const states: Record<string, string> = {
    submitted: t`已提交`,
    transfer: t`待转接`,
    received: t`已接待`,
    verified: t`已核实可售`,
    consented: t`已许可`,
    pending: t`待回执`,
    registered: t`已报备`,
    scheduled: t`已约定`,
    visited: t`已带看`,
    ended: t`已结束`,
    withdrawn: t`已撤回`,
    disputed: t`待复核`,
  };
  const outcomes: Record<string, string> = {
    interested: t`有意向`,
    declined: t`不考虑`,
    signed: t`已签约`,
    undecided: t`待定`,
    opsClosed: t`运营已结案`,
    ownership: t`报备归属`,
    visit: t`到访争议`,
    availability: t`可售争议`,
    duplicate: t`重复报备`,
    conflict: t`归属冲突`,
  };
  const textFields = [
    ["phase", t`分期`],
    ["layout", t`户型`],
    ["saleBatch", t`可售批次`],
    ["scope", t`授权范围`],
    ["authorityRef", t`授权凭证`],
    ["saleProof", t`可售证明`],
    ["priceBasis", t`户型总价依据`],
    ["updater", t`更新责任人`],
    ["channel", t`渠道来源`],
  ] as const;
  const dates = [
    ["validFrom", t`授权开始`],
    ["validUntil", t`授权截止`],
    ["saleUntil", t`可售截止`],
  ] as const;
  const numbers = [
    ["areaSqm", t`面积（㎡）`],
    ["totalWan", t`总价（万元）`],
    ["timeoutMinutes", t`接待时限（分钟）`],
  ] as const;

  return (
    <div className="ops-card">
      {error && (
        <div role="alert" className="ops-banner-error">
          {error}
        </div>
      )}
      {success && <div role="status">{success}</div>}
      <h3>{t`项目授权与接待`}</h3>
      {!product ? (
        <p>{t`没有资料齐全且可核实在售的户型。历史目录仅供参考。`}</p>
      ) : (
        <>
          <label className="ops-filter-group" htmlFor="home-product">
            <span>{t`在售产品`}</span>
            <OptionSelect
              id="home-product"
              aria-label={t`在售产品`}
              value={product.itemKey}
              onValueChange={setSelected}
              options={data.products.map((p) => ({
                value: p.itemKey,
                label: `${p.project} ${p.product}（${p.city}${p.district}）`,
              }))}
            />
          </label>
          <details key={product.projectKey}>
            <summary>{t`指定项目接待人`}</summary>
            {staff.length ? (
              <form
                className="ops-card-actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  const receiver = staff.find(
                    (r) => r.bot === new FormData(e.currentTarget).get("receiver"),
                  );
                  if (receiver)
                    write("appoint", {
                      receiver: receiver.bot,
                      agency: receiver.agency,
                      label: receiver.label,
                      projectKey: product.projectKey,
                    });
                }}
              >
                <label className="ops-filter-group" htmlFor="home-receiver">
                  <span>{t`同城机构接待人`}</span>
                  <AssignmentSelect
                    id="home-receiver"
                    name="receiver"
                    label={t`同城机构接待人`}
                    options={staff.map((r) => ({
                      value: r.bot,
                      label: `${r.label}（${r.agency}）`,
                    }))}
                  />
                </label>
                <Button type="submit" disabled={action.pending} size="sm">{t`确认指派`}</Button>
              </form>
            ) : (
              <p>{t`暂无同城已审核的机构接待人。`}</p>
            )}
          </details>
          {desks.length ? (
            <details key={product.itemKey + data.offers.length}>
              <summary>{t`提交户型授权`}</summary>
              <form
                className="ops-card"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  if (!form.get("deskId")) return setError(t`请选择发布方与接待人。`);
                  const fields: Record<string, unknown> = {
                    itemKey: product.itemKey,
                    deskId: form.get("deskId"),
                  };
                  for (const [key] of textFields) fields[key] = form.get(key);
                  for (const [key] of dates) fields[key] = `${form.get(key)}:00+08:00`;
                  for (const [key] of numbers) fields[key] = Number(form.get(key));
                  write("file", fields);
                }}
              >
                <label className="ops-filter-group" htmlFor="home-desk">
                  <span>{t`发布方与接待人`}</span>
                  <AssignmentSelect
                    id="home-desk"
                    name="deskId"
                    label={t`发布方与接待人`}
                    options={desks.map((d) => ({
                      value: d.id,
                      label: `${d.label}（${d.agency}）`,
                    }))}
                  />
                </label>
                <div className="ops-listing-grid">
                  {textFields.map(([key, label]) => (
                    <label className="ops-filter-group" key={key}>
                      <span>{label}</span>
                      <input required name={key} maxLength={160} />
                    </label>
                  ))}
                  {numbers.map(([key, label]) => (
                    <label className="ops-filter-group" key={key}>
                      <span>{label}</span>
                      <input
                        required
                        type="number"
                        name={key}
                        min={key === "timeoutMinutes" ? 1 : 0.01}
                        step={key === "timeoutMinutes" ? 1 : 0.01}
                      />
                    </label>
                  ))}
                  {dates.map(([key, label]) => (
                    <label className="ops-filter-group" key={key}>
                      <span>
                        {label}（{t`北京时间`}）
                      </span>
                      <input required type="datetime-local" name={key} />
                    </label>
                  ))}
                </div>
                <Button type="submit" disabled={action.pending}>{t`提交审核`}</Button>
              </form>
            </details>
          ) : (
            <p>{t`请先指定项目接待人，当前不开放咨询。`}</p>
          )}
        </>
      )}
      <div className="ops-listing-grid">
        {data.offers.map((o) => {
          const stage = o.approved_at ? "approved" : "pending";
          const desk = data.desks.find((d) => d.id === o.desk_id);
          return (
            <article className="ops-card" key={o.id + stage + String(!!o.stopped_at)}>
              <h3>
                <Facts values={[o.source.project, o.phase, o.layout]} />
              </h3>
              <strong>
                {o.stopped_at
                  ? t`已停盘`
                  : o.available
                    ? t`已开放咨询`
                    : o.approved_at
                      ? t`暂不可咨询`
                      : t`待人工核实`}
              </strong>
              <div>
                <Facts values={[o.agency, desk?.label, t`${o.timeout_minutes} 分钟`]} />
              </div>
              <div>
                <Facts values={[`${o.area_sqm} ㎡`, t`${o.total_wan} 万元`, o.price_basis]} />
              </div>
              <details open={!o.approved_at && !o.stopped_at}>
                <summary>{t`授权与可售依据`}</summary>
                <div>
                  <Facts
                    values={[o.source.city, o.source.district, o.source.product, o.sale_batch]}
                  />
                </div>
                <div>
                  {t`资料时间`} {time(o.source.asOf)}
                </div>
                <div>
                  <Facts values={[t`发布授权 ${o.scope}`, o.authority_ref]} />
                </div>
                <div>
                  {time(o.valid_from)} – {time(o.valid_until)}
                </div>
                <div>
                  <Facts values={[t`可售证明 ${o.sale_proof}`, t`截至 ${time(o.sale_until)}`]} />
                </div>
                <div>
                  <Facts values={[o.channel, o.updater]} />
                </div>
                {o.review_ref && (
                  <div>
                    {t`复核依据`} {o.review_ref}
                  </div>
                )}
              </details>
              {!o.stopped_at && !o.approved_at && (
                <form
                  className="ops-card-actions"
                  onSubmit={(e) => {
                    e.preventDefault();
                    write("approve", {
                      id: o.id,
                      stage,
                      reviewRef: new FormData(e.currentTarget).get("reviewRef"),
                    });
                  }}
                >
                  <label className="ops-filter-group">
                    <span>{t`人工复核依据`}</span>
                    <input required name="reviewRef" maxLength={160} />
                  </label>
                  <Button type="submit" size="sm" disabled={action.pending}>{t`核实并发布`}</Button>
                </form>
              )}
              {!o.stopped_at && (
                <details>
                  <summary>{t`暂停接待`}</summary>
                  <div className="ops-card-actions">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={action.pending}
                      onClick={() => write("stop", { id: o.id, stage })}
                    >{t`关闭此户型`}</Button>
                    {desk?.available && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={action.pending}
                        onClick={() => write("disable", { id: o.desk_id })}
                      >{t`停用此人在本项目的全部接待`}</Button>
                    )}
                  </div>
                </details>
              )}
            </article>
          );
        })}
      </div>
      <h3>{t`接待与渠道台账`}</h3>
      {!data.cases.length && <p>{t`暂无咨询`}</p>}
      <div className="ops-listing-grid">
        {data.cases.map((c) => {
          const offer = data.offers.find((o) => o.id === c.offerId);
          const next = data.desks.filter(
            (d) =>
              d.available &&
              d.id !== c.deskId &&
              d.project_key === offer?.project_key &&
              d.agency === c.agency,
          );
          return (
            <article className="ops-card" key={c.id}>
              <h3>
                <Facts values={[c.project, c.phase, c.layout]} />
              </h3>
              <strong>
                {c.timedOut ? t`接待超时` : states[c.state]} {c.conflict && outcomes[c.conflict]}{" "}
                {c.outcome && outcomes[c.outcome]}
              </strong>
              <div>
                <Facts values={[c.agency, c.receiver, time(c.createdAt)]} />
              </div>
              {!c.available && c.actions.includes("close") && (
                <div>{t`授权或接待已暂停，请处理在途事项。`}</div>
              )}
              <div>
                <Facts values={[t`渠道 ${c.channel}`, t`更新人 ${c.updater}`]} />
              </div>
              <div>
                <Facts values={[t`接收 ${time(c.receivedAt)}`, t`许可 ${time(c.consentedAt)}`]} />
              </div>
              <div>
                <Facts
                  values={[
                    t`报备 ${time(c.submittedAt)}`,
                    c.receipt ? t`回执 ${c.receipt}` : t`待回执`,
                  ]}
                />
              </div>
              {c.visitAt && (
                <div>
                  {t`约定到访`} {time(c.visitAt)}
                </div>
              )}
              <div>
                <Facts values={[t`到访 ${time(c.arrivedAt)}`, t`带看 ${time(c.shownAt)}`]} />
              </div>
              <div>
                {t`渠道结算依据`} {c.settlementRef || t`待核`}
              </div>
              {c.actions.includes("reassign") &&
                (next.length ? (
                  <form
                    className="ops-card-actions"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      if (!f.get("deskId")) return setError(t`请选择同机构接待人。`);
                      write("reassign", {
                        id: c.id,
                        revision: c.revision,
                        deskId: f.get("deskId"),
                        handoffRef: f.get("handoffRef"),
                      });
                    }}
                  >
                    <label className="ops-filter-group" htmlFor={`reassign-${c.id}`}>
                      <span>{t`同机构转接`}</span>
                      <AssignmentSelect
                        id={`reassign-${c.id}`}
                        name="deskId"
                        label={t`同机构转接`}
                        options={next.map((d) => ({
                          value: d.id,
                          label: d.label,
                        }))}
                      />
                    </label>
                    <label className="ops-filter-group">
                      <span>{t`转交依据`}</span>
                      <input required name="handoffRef" maxLength={160} />
                    </label>
                    <Button type="submit" disabled={action.pending} size="sm">{t`确认转接`}</Button>
                  </form>
                ) : (
                  <p>{t`请先指定同机构的其他接待人。`}</p>
                ))}
              {c.actions.includes("close") && (
                <form
                  className="ops-card-actions"
                  onSubmit={(e) => {
                    e.preventDefault();
                    write("close", {
                      id: c.id,
                      revision: c.revision,
                      resolutionRef: new FormData(e.currentTarget).get("resolutionRef"),
                    });
                  }}
                >
                  <label className="ops-filter-group">
                    <span>{t`处理依据`}</span>
                    <input required name="resolutionRef" maxLength={160} />
                  </label>
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={action.pending}
                  >{t`结束事项`}</Button>
                </form>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
