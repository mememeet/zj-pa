import {
  Banner,
  Button,
  Card,
  Collapse,
  Descriptions,
  Empty,
  Input,
  Select,
  Spin,
  TabPane,
  Tabs,
  Tag,
  Typography,
} from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { call } from "./client";
import { useCloudAction } from "./use-cloud-action";

const { Text, Title } = Typography;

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
  name,
  label,
  options,
}: {
  name: "receiver" | "deskId";
  label: string;
  options: { value: string; label: string }[];
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<string>("");
  const value = options.some((o) => o.value === selected) ? selected : "";
  return (
    <>
      <Select
        aria-label={label}
        placeholder={t`请选择`}
        style={{ minWidth: 220 }}
        optionList={options}
        value={value || undefined}
        onChange={(v) => setSelected(String(v ?? ""))}
      />
      <input type="hidden" name={name} value={value} />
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

  if (!data) {
    return (
      <div className="dc-panel" style={{ textAlign: "center", padding: "40px 20px" }}>
        {error ? (
          <Banner type="danger" description={error} closeIcon={null} />
        ) : (
          <Spin tip={t`正在核对新房接待记录…`} />
        )}
      </div>
    );
  }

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
    <div className="dc-panel">
      {error && (
        <div style={{ marginBottom: 14 }}>
          <Banner type="danger" description={error} onClose={() => setError("")} />
        </div>
      )}
      {success && (
        <div style={{ marginBottom: 14 }}>
          <Banner type="success" description={success} onClose={() => setSuccess("")} />
        </div>
      )}

      <Tabs type="line" defaultActiveKey="offers">
        <TabPane itemKey="offers" tab={`${t`项目授权与接待`} (${data.offers.length})`}>
          <div className="dc-stack" style={{ marginTop: 16 }}>
            {!product ? (
              <Empty
                title={t`暂无可核实在售户型`}
                description={t`没有资料齐全且可核实在售的户型。历史目录仅供参考。`}
              />
            ) : (
              <Card bodyStyle={{ padding: "16px 20px" }}>
                <div className="dc-stack" style={{ gap: 14 }}>
                  <div className="dc-row">
                    <Text strong size="small">{t`在售产品`}</Text>
                    <Select
                      aria-label={t`在售产品`}
                      style={{ minWidth: 320 }}
                      value={product.itemKey}
                      onChange={(v) => setSelected(String(v ?? ""))}
                      optionList={data.products.map((p) => ({
                        value: p.itemKey,
                        label: `${p.project} ${p.product}（${p.city}${p.district}）`,
                      }))}
                    />
                  </div>

                  <Collapse>
                    <Collapse.Panel header={t`指定项目接待人`} itemKey="appoint">
                      {staff.length ? (
                        <form
                          className="dc-row"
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
                          <Text size="small">{t`同城机构接待人`}</Text>
                          <AssignmentSelect
                            name="receiver"
                            label={t`同城机构接待人`}
                            options={staff.map((r) => ({
                              value: r.bot,
                              label: `${r.label}（${r.agency}）`,
                            }))}
                          />
                          <Button
                            htmlType="submit"
                            theme="solid"
                            type="primary"
                            size="small"
                            loading={action.pending}
                          >
                            {t`确认指派`}
                          </Button>
                        </form>
                      ) : (
                        <Text type="tertiary" size="small">{t`暂无同城已审核的机构接待人。`}</Text>
                      )}
                    </Collapse.Panel>

                    {desks.length > 0 && (
                      <Collapse.Panel header={t`提交户型授权`} itemKey="file">
                        <form
                          className="dc-stack"
                          style={{ gap: 12 }}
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
                          <div className="dc-row">
                            <Text size="small">{t`发布方与接待人`}</Text>
                            <AssignmentSelect
                              name="deskId"
                              label={t`发布方与接待人`}
                              options={desks.map((d) => ({
                                value: d.id,
                                label: `${d.label}（${d.agency}）`,
                              }))}
                            />
                          </div>
                          <div className="dc-card-grid">
                            {textFields.map(([key, label]) => (
                              <label
                                key={key}
                                htmlFor={`newhome-${key}`}
                                className="dc-stack"
                                style={{ gap: 4 }}
                              >
                                <Text size="small">{label}</Text>
                                <Input id={`newhome-${key}`} required name={key} maxLength={160} />
                              </label>
                            ))}
                            {numbers.map(([key, label]) => (
                              <label key={key} className="dc-stack" style={{ gap: 4 }}>
                                <Text size="small">{label}</Text>
                                <input
                                  required
                                  type="number"
                                  name={key}
                                  min={key === "timeoutMinutes" ? 1 : 0.01}
                                  step={key === "timeoutMinutes" ? 1 : 0.01}
                                  style={{
                                    height: 32,
                                    padding: "0 10px",
                                    borderRadius: 6,
                                    border: "1px solid var(--semi-color-border)",
                                  }}
                                />
                              </label>
                            ))}
                            {dates.map(([key, label]) => (
                              <label key={key} className="dc-stack" style={{ gap: 4 }}>
                                <Text size="small">
                                  {label}（{t`北京时间`}）
                                </Text>
                                <input
                                  required
                                  type="datetime-local"
                                  name={key}
                                  style={{
                                    height: 32,
                                    padding: "0 10px",
                                    borderRadius: 6,
                                    border: "1px solid var(--semi-color-border)",
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                          <div>
                            <Button
                              htmlType="submit"
                              theme="solid"
                              type="primary"
                              loading={action.pending}
                            >
                              {t`提交审核`}
                            </Button>
                          </div>
                        </form>
                      </Collapse.Panel>
                    )}
                  </Collapse>

                  {!desks.length && (
                    <Text
                      type="tertiary"
                      size="small"
                    >{t`请先指定项目接待人，当前不开放咨询。`}</Text>
                  )}
                </div>
              </Card>
            )}

            {data.offers.length > 0 && (
              <div className="dc-card-grid">
                {data.offers.map((o) => {
                  const stage = o.approved_at ? "approved" : "pending";
                  const desk = data.desks.find((d) => d.id === o.desk_id);
                  return (
                    <Card
                      key={o.id + stage + String(!!o.stopped_at)}
                      title={
                        <div className="dc-row-between">
                          <Title heading={5} style={{ margin: 0 }}>
                            {[o.source.project, o.phase, o.layout].filter(Boolean).join(" · ")}
                          </Title>
                          <Tag
                            color={
                              o.stopped_at
                                ? "grey"
                                : o.available
                                  ? "green"
                                  : o.approved_at
                                    ? "orange"
                                    : "blue"
                            }
                            type="light"
                            size="small"
                          >
                            {o.stopped_at
                              ? t`已停盘`
                              : o.available
                                ? t`已开放咨询`
                                : o.approved_at
                                  ? t`暂不可咨询`
                                  : t`待人工核实`}
                          </Tag>
                        </div>
                      }
                      bodyStyle={{ padding: "14px 18px" }}
                    >
                      <div className="dc-stack" style={{ gap: 10 }}>
                        <Descriptions
                          size="small"
                          data={[
                            {
                              key: t`接待机构`,
                              value: [o.agency, desk?.label, t`${o.timeout_minutes} 分钟`]
                                .filter(Boolean)
                                .join(" · "),
                            },
                            {
                              key: t`户型总价`,
                              value: `${o.area_sqm} ㎡ · ${t`${o.total_wan} 万元`} · ${o.price_basis}`,
                            },
                            {
                              key: t`授权依据`,
                              value: `${o.scope} · ${o.authority_ref} (${time(o.valid_from)} – ${time(o.valid_until)})`,
                            },
                            {
                              key: t`可售证明`,
                              value: `${o.sale_proof} · ${t`截至`} ${time(o.sale_until)}`,
                            },
                            ...(o.review_ref ? [{ key: t`复核依据`, value: o.review_ref }] : []),
                          ]}
                        />

                        {!o.stopped_at && !o.approved_at && (
                          <form
                            className="dc-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              write("approve", {
                                id: o.id,
                                stage,
                                reviewRef: new FormData(e.currentTarget).get("reviewRef"),
                              });
                            }}
                          >
                            <Input
                              required
                              name="reviewRef"
                              maxLength={160}
                              placeholder={t`填写人工复核依据`}
                              style={{ flex: 1 }}
                            />
                            <Button
                              htmlType="submit"
                              theme="solid"
                              type="primary"
                              size="small"
                              loading={action.pending}
                            >
                              {t`核实并发布`}
                            </Button>
                          </form>
                        )}

                        {!o.stopped_at && (
                          <div className="dc-row">
                            <Button
                              theme="light"
                              type="danger"
                              size="small"
                              disabled={action.pending}
                              onClick={() => write("stop", { id: o.id, stage })}
                            >
                              {t`关闭此户型`}
                            </Button>
                            {desk?.available && (
                              <Button
                                theme="outline"
                                type="danger"
                                size="small"
                                disabled={action.pending}
                                onClick={() => write("disable", { id: o.desk_id })}
                              >
                                {t`停用此人全部接待`}
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        </TabPane>

        <TabPane itemKey="cases" tab={`${t`接待与渠道台账`} (${data.cases.length})`}>
          <div style={{ marginTop: 16 }}>
            {!data.cases.length ? (
              <Empty
                title={t`暂无新房接待咨询`}
                description={t`产生新房报备与带看咨询后将在此追踪。`}
              />
            ) : (
              <div className="dc-card-grid">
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
                    <Card
                      key={c.id}
                      title={
                        <div className="dc-row-between">
                          <Title heading={5} style={{ margin: 0 }}>
                            {[c.project, c.phase, c.layout].filter(Boolean).join(" · ")}
                          </Title>
                          <Tag color={c.timedOut ? "red" : "blue"} type="light" size="small">
                            {c.timedOut ? t`接待超时` : states[c.state] || c.state}
                          </Tag>
                        </div>
                      }
                      bodyStyle={{ padding: "14px 18px" }}
                    >
                      <div className="dc-stack" style={{ gap: 10 }}>
                        <Descriptions
                          size="small"
                          data={[
                            { key: t`机构与接待`, value: `${c.agency} · ${c.receiver}` },
                            {
                              key: t`渠道与更新人`,
                              value: `${c.channel} · ${c.updater}`,
                            },
                            {
                              key: t`报备与回执`,
                              value: `${time(c.submittedAt)} · ${c.receipt || t`待回执`}`,
                            },
                            {
                              key: t`到访与带看`,
                              value: `${time(c.arrivedAt)} / ${time(c.shownAt)}`,
                            },
                            {
                              key: t`渠道结算依据`,
                              value: c.settlementRef || t`待核`,
                            },
                            ...(c.conflict || c.outcome
                              ? [
                                  {
                                    key: t`状态补充`,
                                    value: [
                                      c.conflict && outcomes[c.conflict],
                                      c.outcome && outcomes[c.outcome],
                                    ]
                                      .filter(Boolean)
                                      .join(" · "),
                                  },
                                ]
                              : []),
                          ]}
                        />

                        {c.actions.includes("reassign") &&
                          (next.length ? (
                            <form
                              className="dc-stack"
                              style={{ gap: 8 }}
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
                              <AssignmentSelect
                                name="deskId"
                                label={t`同机构转接`}
                                options={next.map((d) => ({ value: d.id, label: d.label }))}
                              />
                              <div className="dc-row">
                                <Input
                                  required
                                  name="handoffRef"
                                  maxLength={160}
                                  placeholder={t`填写转交依据`}
                                  style={{ flex: 1 }}
                                />
                                <Button
                                  htmlType="submit"
                                  theme="solid"
                                  size="small"
                                  loading={action.pending}
                                >
                                  {t`确认转接`}
                                </Button>
                              </div>
                            </form>
                          ) : (
                            <Text
                              type="tertiary"
                              size="small"
                            >{t`请先指定同机构的其他接待人。`}</Text>
                          ))}

                        {c.actions.includes("close") && (
                          <form
                            className="dc-row"
                            onSubmit={(e) => {
                              e.preventDefault();
                              write("close", {
                                id: c.id,
                                revision: c.revision,
                                resolutionRef: new FormData(e.currentTarget).get("resolutionRef"),
                              });
                            }}
                          >
                            <Input
                              required
                              name="resolutionRef"
                              maxLength={160}
                              placeholder={t`填写处理依据`}
                              style={{ flex: 1 }}
                            />
                            <Button
                              htmlType="submit"
                              theme="outline"
                              size="small"
                              loading={action.pending}
                            >
                              {t`结束事项`}
                            </Button>
                          </form>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        </TabPane>
      </Tabs>
    </div>
  );
}
