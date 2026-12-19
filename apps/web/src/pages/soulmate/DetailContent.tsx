import { useLingui } from "@lingui/react/macro";
import type { SellerHome } from "@rakazo/contracts/soulmate-client";
import { homeSummary, intakeSummary, privateHomes } from "@rakazo/contracts/soulmate-client";
import type { SellerDetailKey } from "@rakazo/contracts/soulmate-property";
import {
  buyerDemandFromFields,
  canonicalFromListing,
  canonicalFromSellerHome,
  detectPropertyGaps,
  extractSellerStructuredPatch,
} from "@rakazo/contracts/soulmate-property";
import { Button, Input } from "@rakazo/ui-web";
import {
  Bell,
  Brain,
  ChevronRight,
  FileText,
  LogOut,
  Palette,
  Plug,
  Plus,
  ShieldCheck,
} from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { CreditPanel } from "./CreditPanel";
import { Connections, Mortgage } from "./DetailForms";
import type { ActionForm, CatalogItem, Field, Panel } from "./DetailPages";
import { Facts } from "./Facts";
import { checkMandateListing, useMandateSection } from "./MandatePanel";
import { PropertyProfileSections, WEB_SELLER_DETAIL_FIELDS } from "./PropertyProfileSections";
import { SystemMessages } from "./SystemMessages";
import type { Bootstrap, Demand, Listing, Role, Thread } from "./types";
import type { CloudClient } from "./use-cloud-action";

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
interface Props {
  board: { id: string; demand_id: string; revision: number; summary: Record<string, string> }[];
  current: Panel | null;
  thread?: Thread;
  boot: Bootstrap;
  role?: Role;
  demand?: Demand;
  catalog: { list: CatalogItem[]; notice?: string; total?: number } | null;
  setCatalog: Dispatch<
    SetStateAction<{ list: CatalogItem[]; notice?: string; total?: number } | null>
  >;
  listings: Listing[];
  setListings: Dispatch<SetStateAction<Listing[]>>;
  selection: string[];
  setSelection: Dispatch<SetStateAction<string[]>>;
  detail: CatalogItem | null;
  row: (label: string, action: () => void, detailText?: ReactNode, icon?: ReactNode) => ReactNode;
  status: (value: string) => string;
  label: (key: string) => string;
  fields: (keys: string[], values?: Record<string, unknown>) => Field[];
  listingForm: (home: SellerHome) => void;
  setForm: Dispatch<SetStateAction<ActionForm | null>>;
  busy: boolean;
  run: (action: (client: CloudClient) => Promise<void>) => void;
  business: (
    client: CloudClient,
    channel: string,
    action: string,
    input: Record<string, unknown>,
    label: string,
  ) => Promise<unknown>;
  read: <T>(channel: string, action: string, input?: Record<string, unknown>) => Promise<T>;
  open: (value: Panel) => void;
  updateBoot: (boot: Bootstrap) => void;
  updateThread: (thread: Thread) => void;
  renderCase: () => ReactNode;
  close: () => void;
}
export function DetailContent(props: Props) {
  const { t } = useLingui();
  const {
    current,
    thread,
    boot,
    board,
    role,
    demand,
    catalog,
    setCatalog,
    listings,
    setListings,
    selection,
    setSelection,
    detail,
    row,
    status,
    fields,
    listingForm,
    setForm,
    busy,
    run,
    business,
    read,
    open,
    updateBoot,
    renderCase,
    close,
    label,
  } = props;

  const mandates = useMandateSection(props);
  if (!current) return null;
  if (current.kind === "my")
    return (
      <>
        <p className="sm-profile-mark">Soulmate</p>
        {row(
          t`系统消息`,
          () => open({ kind: "systemMessages" }),
          boot.system_messages?.unread_count || undefined,
          <Bell />,
        )}
        {row(
          t`我的信用分`,
          () => open({ kind: "credit" }),
          boot.credit
            ? `${boot.credit.score_text} 分（${boot.credit.tier_label}）`
            : t`80 分（信用良好）`,
          <ShieldCheck />,
        )}
        {row(t`我的记忆`, () => open({ kind: "memories" }), undefined, <Brain />)}
        {row(t`外观`, () => open({ kind: "appearance" }), undefined, <Palette />)}
        {row(t`通知`, () => open({ kind: "notifications" }), undefined, <Bell />)}
        {row(t`连接`, () => open({ kind: "connections" }), undefined, <Plug />)}
        <Button
          variant="text"
          onClick={() =>
            void run(async (client) => {
              await client.logout();
              close();
            })
          }
        >
          <LogOut size={16} />
          {t`退出登录`}
        </Button>
      </>
    );
  if (current.kind === "systemMessages") return <SystemMessages {...props} />;
  if (current.kind === "credit")
    return (
      <CreditPanel boot={boot} busy={busy} run={run} updateBoot={updateBoot} caseId={current.id} />
    );
  if (current.kind === "appearance")
    return (
      <fieldset className="sm-radio-list">
        <legend>{t`选择外观`}</legend>
        {[
          { value: "light", label: t`白色` },
          { value: "dark", label: t`深色` },
          { value: "system", label: t`跟随系统` },
        ].map((x) => (
          <label key={x.value}>
            <span>{x.label}</span>
            <input
              type="radio"
              name="appearance"
              checked={(boot.preferences.appearance || "light") === x.value}
              onChange={() =>
                void run(async (client) =>
                  updateBoot(await client.call<Bootstrap>("preferences", { appearance: x.value })),
                )
              }
            />
          </label>
        ))}
      </fieldset>
    );
  if (current.kind === "notifications")
    return (
      <>
        <p>{t`在重新进入或切回页面时，自动更新事项进展。`}</p>
        <label className="sm-check">
          <input
            type="checkbox"
            checked={!!boot.preferences.notifications}
            onChange={(e) =>
              void run(async (client) =>
                updateBoot(
                  await client.call<Bootstrap>("preferences", { notifications: e.target.checked }),
                ),
              )
            }
          />
          {t`保存事项通知偏好`}
        </label>
        <p className="sm-muted">{t`浏览器后台推送尚未开通。`}</p>
      </>
    );
  if (current.kind === "memories")
    return (
      <>
        <p className="sm-muted">{t`小安只使用你允许的全局记忆和当前助理的记忆。`}</p>
        {boot.memories.map((m) => (
          <div key={m.id} className="sm-memory">
            <small>
              {m.assistant_id
                ? boot.assistants.find((a) => a.id === m.assistant_id)?.name
                : t`所有助理`}
            </small>
            <p>{m.body}</p>
            <Button
              size="sm"
              variant="text"
              onClick={() =>
                setForm({
                  key: `memory:${m.id}`,
                  title: t`编辑记忆`,
                  fields: [
                    {
                      key: "text",
                      label: t`记忆内容`,
                      value: m.body,
                      type: "textarea",
                      required: true,
                    },
                  ],
                  submit: async (values, client) => {
                    updateBoot(
                      await client.call<Bootstrap>("saveMemory", {
                        id: m.id,
                        text: values.text,
                        ...(m.assistant_id ? { assistantId: m.assistant_id } : {}),
                      }),
                    );
                    setForm(null);
                  },
                })
              }
            >{t`编辑`}</Button>
            <Button
              size="sm"
              variant="text"
              onClick={() =>
                setForm({
                  key: `delete-memory:${m.id}`,
                  title: t`删除记忆`,
                  fields: [],
                  consent: t`删除后，小安将不再使用这条记忆。`,
                  submit: async (_values, client) => {
                    updateBoot(await client.call<Bootstrap>("deleteMemory", { id: m.id }));
                    setForm(null);
                  },
                })
              }
            >{t`删除`}</Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="lg"
          onClick={() =>
            setForm({
              key: "new-memory",
              title: t`添加记忆`,
              fields: [
                { key: "text", label: t`记忆内容`, type: "textarea", required: true },
                {
                  key: "scope",
                  label: t`使用范围`,
                  options: [
                    { value: "all", label: t`所有助理` },
                    ...boot.assistants.map((a) => ({ value: a.id, label: a.name })),
                  ],
                  value: thread?.assistant.id || "all",
                  required: true,
                },
              ],
              submit: async (values, client) => {
                updateBoot(
                  await client.call<Bootstrap>("saveMemory", {
                    text: values.text,
                    ...(values.scope !== "all" ? { assistantId: values.scope } : {}),
                  }),
                );
                setForm(null);
              },
            })
          }
        >
          <Plus />
          {t`添加记忆`}
        </Button>
      </>
    );
  if (current.kind === "connections")
    return (
      <Connections
        boot={boot}
        busy={busy}
        form={setForm}
        update={updateBoot}
        done={() => setForm(null)}
      />
    );
  if (!thread) return <p>{t`请先选择一位AI助理。`}</p>;
  const profile = intakeSummary(thread);
  if (current.kind === "demand")
    return (
      <>
        <div className="sm-saved-facts">
          {demand ? (
            Object.entries(profile.change || demand.fields)
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <p key={k}>
                  <small>{label(k)}</small>
                  <strong>{v || t`还没确定`}</strong>
                </p>
              ))
          ) : (
            <p>{t`告诉小安你想在哪儿买房。`}</p>
          )}
        </div>
        {profile.change && <p>{t`新条件仅自己可见。撤回共享后可按新条件重新共享。`}</p>}
        {demand?.handoff &&
          row(t`撤回共享`, () =>
            setForm({
              key: "withdraw",
              title: t`撤回共享`,
              fields: [],
              consent: t`确认停止共享这份需求。`,
              submit: async (_, client) => {
                await business(
                  client,
                  "business",
                  "withdraw",
                  { demand: demand.id, revision: demand.revision, handoff: demand.handoff?.id },
                  t`已撤回共享`,
                );
                setForm(null);
              },
            }),
          )}
        {demand && !demand.handoff && (
          <Button
            size="lg"
            onClick={() =>
              setForm({
                key: "edit-demand",
                title: t`编辑条件`,
                fields: fields(
                  ["city", "area", "rooms", "size", "budget", "commute", "preferences"],
                  profile.fields,
                ).map((f) => ({ ...f, required: f.key === "city" })),
                submit: async (values, client) => {
                  await business(
                    client,
                    "business",
                    "save",
                    { demand: demand.id, revision: demand.revision, fields: values },
                    t`已更新找房条件`,
                  );
                  setForm(null);
                },
              })
            }
          >{t`编辑条件`}</Button>
        )}
        {demand &&
          !demand.handoff &&
          row(t`授权本城经纪人看需求摘要`, () =>
            setForm({
              key: "confirm-demand",
              title: t`共享找房需求`,
              fields: fields(["city"], profile.fields),
              consent: t`我同意向审核通过的本城经纪人共享这份条件摘要，不含我的私人对话。`,
              submit: async (values, client) => {
                await business(
                  client,
                  "business",
                  "confirm",
                  {
                    demand: demand.id,
                    revision: demand.revision,
                    city: values.city,
                    audience: "approved_city_brokers",
                  },
                  t`已共享当前版本需求摘要`,
                );
                setForm(null);
              },
            }),
          )}
        {mandates.section}
        {demand?.offers.map((b) =>
          row(t`选择 ${b.name} 跟进`, () =>
            setForm({
              key: `accept:${b.id}`,
              title: t`确认经纪人`,
              fields: [],
              consent: t`我确认由这位经纪人跟进当前找房需求。`,
              submit: async (_values, client) => {
                await business(
                  client,
                  "business",
                  "accept",
                  {
                    demand: demand.id,
                    revision: demand.revision,
                    handoff: demand.handoff!.id,
                    broker: b.id,
                  },
                  t`已确认经纪人跟进`,
                );
                setForm(null);
              },
            }),
          ),
        )}
      </>
    );
  if (current.kind === "progress")
    return (
      <>
        {role === "buyer" &&
          row(
            t`找房条件`,
            () => open({ kind: "demand" }),
            demand ? <Facts values={Object.values(demand.fields)} /> : t`待整理`,
          )}
        {role === "buyer" && row(t`查看房源`, () => open({ kind: "properties" }))}
        {role === "seller" && row(t`我的房屋`, () => open({ kind: "seller" }))}
        {role === "broker" && row(t`我的服务`, () => open({ kind: "broker" }))}
        {thread.journeys.cases.length ? (
          <section className="sm-detail-section">
            <h2>{t`安家事项`}</h2>
            {thread.journeys.cases.map((item) =>
              row(item.title, () => open({ kind: "case", id: item.id }), status(item.status)),
            )}
          </section>
        ) : (
          <p className="sm-muted">{t`新的安家进展会在这里慢慢整理。`}</p>
        )}
      </>
    );
  if (current.kind === "properties")
    return (
      <>
        {demand && row(t`查看或修改购房需求`, () => open({ kind: "demand" }))}
        <details open={!profile.fields.city}>
          <summary>
            <Facts values={[profile.location, profile.criteria, t`筛选`].filter(Boolean)} />
          </summary>
          <form
            className="sm-search"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              void run(async () => {
                const city = String(data.get("city") || "");
                const [found, published] = await Promise.all([
                  read<{ list: CatalogItem[]; notice?: string; total?: number }>(
                    "catalog",
                    "catalogSearch",
                    {
                      ...(demand ? { demand: demand.id } : {}),
                      city,
                      district: String(data.get("district") || ""),
                      query: String(data.get("query") || ""),
                      limit: 30,
                    },
                  ),
                  read<{ list: Listing[] }>("business", "listings", {
                    ...(demand ? { demand: demand.id } : {}),
                    district: String(data.get("district") || ""),
                    city,
                  }),
                ]);
                setCatalog(found);
                setListings(published.list);
              });
            }}
          >
            <label htmlFor="sm-search-city">
              {t`城市`}
              <Input
                id="sm-search-city"
                name="city"
                required
                defaultValue={profile.fields.city || ""}
                placeholder={t`例如上海`}
              />
            </label>
            <label htmlFor="sm-search-district">
              {t`区域`}
              <Input
                id="sm-search-district"
                name="district"
                defaultValue={profile.fields.area || ""}
              />
            </label>
            <label htmlFor="sm-search-query">
              {t`小区或项目`}
              <Input id="sm-search-query" name="query" />
            </label>
            <Button variant="outline" type="submit" disabled={busy}>{t`筛选房源`}</Button>
          </form>
        </details>
        {catalog && (
          <p className="sm-muted">
            <Facts values={[t`资料库共 ${catalog.total || 0} 条参考结果`, t`具体信息需核实`]} />
          </p>
        )}
        {catalog?.notice && <p className="sm-muted">{catalog.notice}</p>}
        <div className="sm-property-list">
          {catalog?.list.map((item) => (
            <article className="sm-property-card" key={item.key}>
              <button type="button" onClick={() => open({ kind: "listing", id: item.key })}>
                {item.cover_url ? (
                  <img src={item.cover_url} alt="" />
                ) : (
                  <div className="sm-property-placeholder">
                    <FileText />
                  </div>
                )}
                <div>
                  <h2>{item.title || item.name}</h2>
                  <p>
                    <Facts
                      values={[
                        item.city,
                        item.district,
                        item.bedrooms ? t`${item.bedrooms}居` : t`户型待核实`,
                        item.area_min_sqm ? t`${item.area_min_sqm}㎡起` : t`面积待核实`,
                      ]}
                    />
                  </p>
                  <strong>
                    {item.price_min_wan ? t`${item.price_min_wan} 万元起` : t`价格待核实`}
                  </strong>
                </div>
                <ChevronRight />
              </button>
              <label className="sm-check">
                <input
                  type="checkbox"
                  checked={selection.includes(item.key)}
                  onChange={(event) =>
                    setSelection((all) =>
                      event.target.checked
                        ? [...all, item.key].slice(-4)
                        : all.filter((k) => k !== item.key),
                    )
                  }
                />
                {t`加入对比`}
              </label>
            </article>
          ))}
        </div>
        {catalog && !catalog.list.length && (
          <p>{t`当前没有符合这些条件的参考资料，可以调整条件继续找。`}</p>
        )}
        {selection.length > 1 && (
          <Button
            size="lg"
            onClick={() => open({ kind: "compare" })}
          >{t`对比 ${selection.length} 套房源`}</Button>
        )}
        {listings.length > 0 && (
          <section className="sm-detail-section">
            <h2>{t`已审核挂牌`}</h2>
            {listings.map((l) =>
              row(
                l.title,
                () => open({ kind: "listing", id: `published:${l.id}` }),
                <Facts values={[l.area, l.rooms, `${l.price_wan} ${t`万元`}`]} />,
              ),
            )}
          </section>
        )}
      </>
    );
  if (current.kind === "listing") {
    if (current.fromMandate && !mandates.reply) return mandates.section;
    const published = current.fromMandate
      ? mandates.reply
      : current.id?.startsWith("published:")
        ? listings.find((l) => l.id === current.id!.slice(10))
        : undefined;
    if (published) {
      const canonical = canonicalFromListing(published);
      const gaps = demand
        ? detectPropertyGaps(buyerDemandFromFields(demand.fields), canonical)
        : [];
      return (
        <>
          <h2>{published.title}</h2>
          <p>
            <Facts values={[published.city, published.area, published.rooms]} />
          </p>
          <p className="sm-price">
            {published.price_wan} <small>{t`万元`}</small>
          </p>
          <p>{published.facts}</p>
          <PropertyProfileSections record={canonical} visibility="public" gaps={gaps} />
          {demand ? (
            <Button
              size="lg"
              onClick={() =>
                setForm({
                  key: `open:${published.id}`,
                  title: t`发起房源咨询`,
                  fields: [
                    {
                      key: "question",
                      label: t`想先向卖家核实什么？`,
                      type: "textarea",
                      required: true,
                    },
                  ],
                  consent: t`我同意为本次咨询共享当前找房条件摘要，不含私人对话。`,
                  submit: async (values, client) => {
                    if (
                      current.fromMandate &&
                      !(await checkMandateListing(client, thread, published))
                    )
                      throw Error(t`房源回应已变化，请重新查看。`);
                    const value = await business(
                      client,
                      "journey",
                      "open",
                      {
                        listing: published.id,
                        ...(current.fromMandate ? { listing_revision: published.revision } : {}),
                        demand: demand.id,
                        demand_revision: demand.revision,
                        data: { consult_consent: true, question: values.question },
                      },
                      t`已发起房源咨询`,
                    );
                    setForm(null);
                    open({ kind: "case", id: object(value).id as string });
                  },
                })
              }
            >{t`请小安帮我咨询`}</Button>
          ) : (
            row(t`先确认找房条件`, () => open({ kind: "demand" }))
          )}
        </>
      );
    }
    return detail ? (
      <>
        {detail.cover_url && <img className="sm-detail-cover" src={detail.cover_url} alt="" />}
        {detail.media?.map((m, i) =>
          m.url ? (
            <img
              className="sm-detail-cover"
              key={m.url}
              src={m.url}
              alt={m.caption || t`房源图片 ${i + 1}`}
            />
          ) : null,
        )}
        <p>
          <Facts
            values={[
              detail.city,
              detail.district,
              detail.bedrooms ? t`${detail.bedrooms}居` : t`户型待核实`,
            ]}
          />
        </p>
        <p className="sm-price">
          {detail.price_min_wan || t`待核实`} <small>{t`万元起`}</small>
        </p>
        <p>{detail.area_min_sqm ? t`建筑面积 ${detail.area_min_sqm} ㎡起` : t`面积待核实`}</p>
        <p className="sm-muted">{t`这是来源资料，不代表已获业主授权的当前挂牌。`}</p>
        {detail.source_as_of && (
          <p className="sm-muted">
            {t`来源更新`}：{detail.source_as_of.slice(0, 10)}
          </p>
        )}
        {detail.source?.url && /^https:\/\//.test(detail.source.url) && (
          <a href={detail.source.url} target="_blank" rel="noreferrer">{t`查看原始来源`}</a>
        )}
        {row(t`房贷试算`, () => open({ kind: "mortgage", id: detail.key }))}
      </>
    ) : null;
  }
  if (current.kind === "compare")
    return (
      <div className="sm-compare">
        <table>
          <thead>
            <tr>
              <th>{t`项目`}</th>
              {catalog?.list
                .filter((x) => selection.includes(x.key))
                .map((x) => (
                  <th key={x.key}>{x.title}</th>
                ))}
            </tr>
          </thead>
          <tbody>
            {[t`参考总价`, t`建筑面积`, t`户型`, t`区域`].map((name, i) => (
              <tr key={name}>
                <th>{name}</th>
                {catalog?.list
                  .filter((x) => selection.includes(x.key))
                  .map((x) => (
                    <td key={x.key}>
                      {i === 0
                        ? x.price_min_wan
                          ? t`${x.price_min_wan} 万元起`
                          : t`待核实`
                        : i === 1
                          ? x.area_min_sqm
                            ? t`${x.area_min_sqm} ㎡起`
                            : t`待核实`
                          : i === 2
                            ? x.bedrooms
                              ? t`${x.bedrooms}居`
                              : t`待核实`
                            : x.district || t`待核实`}
                    </td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (current.kind === "mortgage") return <Mortgage />;
  if (current.kind === "seller")
    return (
      <>
        {!privateHomes(thread.journeys.drafts).length &&
          !thread.business.list?.length &&
          !thread.business.questions?.length && (
            <p>{t`告诉小安你想卖的房子在哪里，房屋信息会保存在这里。`}</p>
          )}
        {privateHomes(thread.journeys.drafts).map((home) => {
          const { title, layout, publicFields } = homeSummary(home),
            b = home.body;
          return (
            <div className="sm-memory" key={home.id}>
              <h2>{title || t`我的房屋`}</h2>
              {layout && <p>{layout}</p>}
              {b.netWan && <p>{t`期望到手价 ${b.netWan} 万`}</p>}
              {b.unclassifiedWan && <p>{t`期望价格 ${b.unclassifiedWan} 万`}</p>}
              {publicFields.price && <p>{t`挂牌价 ${publicFields.price} 万`}</p>}
              <Facts values={[b.features, b.facts, b.plan]} />
              <PropertyProfileSections
                record={canonicalFromSellerHome(home)}
                visibility="private"
              />
              <Button
                size="lg"
                variant="outline"
                onClick={() =>
                  setForm({
                    key: `details:${home.id}:${home.revision}`,
                    title: t`完善房屋细节`,
                    fields: WEB_SELLER_DETAIL_FIELDS.map((f) => ({
                      key: f.key,
                      label: f.label,
                      required: false,
                      value: "",
                    })),
                    submit: async (values, client) => {
                      const quotes: Partial<Record<SellerDetailKey, string>> = {};
                      for (const f of WEB_SELLER_DETAIL_FIELDS) {
                        const v = values[f.key]?.trim();
                        if (v) quotes[f.key] = v;
                      }
                      if (!Object.keys(quotes).length) return;
                      const merged = extractSellerStructuredPatch(
                        quotes,
                        b.profile as Record<string, unknown> | undefined,
                        b.fieldMeta,
                      );
                      if (!merged.changedPaths.length) return;
                      await business(
                        client,
                        "journey",
                        "draftSave",
                        {
                          draft: home.id,
                          revision: home.revision,
                          data: { profile: merged.profile, fieldMeta: merged.fieldMeta },
                        },
                        t`已完善房屋细节`,
                      );
                      setForm(null);
                    },
                  })
                }
              >{t`完善房屋细节`}</Button>
              <Button size="lg" onClick={() => listingForm(home)}>{t`准备挂牌`}</Button>
            </div>
          );
        })}
        {thread.business.list?.map((l) => (
          <div className="sm-memory" key={l.id}>
            <h2>{l.title}</h2>
            <p>
              <Facts values={[l.city, l.area, l.rooms]} />
            </p>
            <p>
              <Facts values={[`${l.price_wan} ${t`万元`}`, status(l.status || "")]} />
            </p>
            <p>{l.facts}</p>
            {mandates.forListing?.(l)}
            {l.status !== "withdrawn" && (
              <Button
                variant="text"
                size="sm"
                onClick={() =>
                  setForm({
                    key: `unlist:${l.id}`,
                    title: l.status === "pending" ? t`撤回审核` : t`下架房屋`,
                    fields: [],
                    consent:
                      l.status === "pending"
                        ? t`我确认撤回本次房屋审核申请。`
                        : t`我确认下架该房屋，相关对接将按原规则处理。`,
                    submit: async (_values, client) => {
                      await business(
                        client,
                        "business",
                        "unlist",
                        { listing: l.id, revision: l.revision },
                        l.status === "pending" ? t`已撤回审核申请` : t`已下架房屋`,
                      );
                      setForm(null);
                    },
                  })
                }
              >
                {l.status === "pending" ? t`撤回审核` : t`下架`}
              </Button>
            )}
          </div>
        ))}
        {mandates.section}
        {thread.business.questions?.map((q) => (
          <div className="sm-memory" key={q.id}>
            <h2>{q.title}</h2>
            <p>{q.question}</p>
            {q.answer ? (
              <p>{q.answer}</p>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setForm({
                    key: `answer:${q.id}`,
                    title: t`核实答复`,
                    fields: [
                      { key: "answer", label: t`我的核实答复`, type: "textarea", required: true },
                    ],
                    submit: async (values, client) => {
                      await business(
                        client,
                        "business",
                        "answer",
                        { id: q.id, answer: values.answer },
                        t`已提交核实答复`,
                      );
                      setForm(null);
                    },
                  })
                }
              >{t`回复咨询`}</Button>
            )}
          </div>
        ))}
      </>
    );
  if (current.kind === "broker")
    return (
      <>
        {thread.business.broker ? (
          <div className="sm-detail-summary">
            <h2>{thread.business.broker.name}</h2>
            <p>
              <Facts
                values={[
                  profile.serviceLocation,
                  thread.business.broker.organization || "",
                  status(thread.business.broker.status),
                ]}
              />
            </p>
          </div>
        ) : (
          <p>
            {[profile.serviceLocation, profile.service.name, profile.service.organization]
              .filter(Boolean)
              .join("，")}
          </p>
        )}
        {thread.business.broker?.review_note && <p>{thread.business.broker.review_note}</p>}
        {profile.editable && (
          <Button
            size="lg"
            onClick={() =>
              setForm({
                key: "applyBroker",
                title: t`经纪服务资料`,
                fields: [
                  { key: "name", label: t`姓名`, value: profile.service.name, required: true },
                  ...fields(["city"], profile.service),
                  {
                    key: "organization",
                    value: profile.service.organization,
                    label: t`所属机构`,
                    required: true,
                  },
                  {
                    key: "verificationRef",
                    label: t`核验资料凭据（请勿填写证件号码）`,
                    required: true,
                  },
                ],
                consent: t`我同意服务约定与《知己社区公约》，确认所提交的资料真实有效。`,
                submit: async (values, client) => {
                  await business(
                    client,
                    "business",
                    "applyBroker",
                    { ...values, agreed: true },
                    t`已提交经纪服务资料`,
                  );
                  setForm(null);
                },
              })
            }
          >
            {thread.business.broker ? t`补正并重新提交` : t`提交服务资料`}
          </Button>
        )}
        {mandates.section}
        {thread.business.broker?.status === "approved" &&
          board.map((item) => (
            <div className="sm-memory" key={item.id}>
              <h2>{t`客户找房需求`}</h2>
              <p>
                <Facts values={Object.values(item.summary || {})} />
              </p>
              <Button
                variant="outline"
                onClick={() =>
                  setForm({
                    key: `offer:${item.id}`,
                    title: t`申请跟进需求`,
                    fields: [],
                    consent: t`我确认可在授权范围内为该需求提供服务。`,
                    submit: async (_values, client) => {
                      await business(
                        client,
                        "business",
                        "offer",
                        { handoff: item.id },
                        t`已申请跟进需求，等待客户确认`,
                      );
                      setForm(null);
                    },
                  })
                }
              >{t`申请跟进`}</Button>
            </div>
          ))}
        {thread.journeys.cases.map((item) =>
          row(item.title, () => open({ kind: "case", id: item.id }), status(item.status)),
        )}
      </>
    );
  if (current.kind === "case") return renderCase();
  return null;
}
