import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { Field } from "./DetailPages";
import { Facts } from "./Facts";
import type { Journey } from "./types";

interface Props {
  journey: Journey;
  appointment: Record<string, unknown>;
  ended: boolean;
  isParty: boolean;
  row: (label: string, action: () => void) => ReactNode;
  status: (value: string) => string;
  textValue: (value: unknown) => string;
  fields: (keys: string[]) => Field[];
  confirm: (
    name: string,
    action: string,
    data: Record<string, unknown>,
    consent?: string,
    fields?: Field[],
  ) => void;
}

export function CaseViewingSections({
  journey: c,
  appointment,
  ended,
  isParty,
  row,
  status,
  textValue,
  fields,
  confirm,
}: Props) {
  const { t } = useLingui();
  return (
    <>
      {!ended && (
        <section className="sm-detail-section">
          <h2>{t`对接与沟通`}</h2>
          {c.data.conversation_open ? (
            row(t`发送共同会话消息`, () =>
              confirm(t`发送共同会话消息`, "message", {}, undefined, fields(["text"])),
            )
          ) : (
            <>
              <p className="sm-muted">{t`双方分别确认对接，适用方案生效后开通共同会话。`}</p>
              {isParty &&
                row(t`确认本次对接`, () =>
                  confirm(
                    t`确认本次对接`,
                    "connectConfirm",
                    { consent: true },
                    t`我已核对当前对接对象与方案。`,
                  ),
                )}
              {isParty &&
                row(t`查看开通方案`, () =>
                  confirm(
                    t`申请开通会话`,
                    "payRequest",
                    {},
                    t`我已核对开通范围，申请按当前方案办理。`,
                  ),
                )}
            </>
          )}
          {c.side === "seller" &&
            row(t`核实房屋答复`, () =>
              confirm(
                t`核实房屋答复`,
                "humanAnswer",
                {},
                t`我已核对答复内容和接收人。本次不会改动公开挂牌。`,
                [
                  ...fields(["text"]),
                  {
                    key: "archive",
                    label: t`答复范围`,
                    required: true,
                    options: [
                      { value: "consult", label: t`仅回复本次咨询` },
                      { value: "private", label: t`回复并另存私人档案` },
                    ],
                  },
                ],
              ),
            )}
        </section>
      )}
      <section className="sm-detail-section">
        <h2>{t`预约与看房`}</h2>
        {!!appointment.time && (
          <p>
            <Facts
              values={[
                new Date(textValue(appointment.time)).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour12: false,
                }),
                t`北京时间`,
                status(textValue(appointment.status)),
              ]}
            />
          </p>
        )}
        {!!appointment.place && <p>{textValue(appointment.place)}</p>}
        {c.side === "seller" &&
          Array.isArray(c.data.private_answers) &&
          c.data.private_answers.map((answer, i) => (
            <p key={i}>
              {t`私人档案（仅自己可见）`}
              <br />
              {textValue(answer.question)}
              <br />
              {textValue(answer.answer)}
            </p>
          ))}
        {!ended && !!c.data.conversation_open && isParty && (
          <>
            {(!appointment.status ||
              ["canceled", "declined", "expired"].includes(textValue(appointment.status))) &&
              row(t`提出看房预约`, () =>
                confirm(t`提出看房预约`, "book", {}, t`发送后等待对方确认。`, fields(["time"])),
              )}
            {["proposed", "countered", "confirmed"].includes(textValue(appointment.status)) &&
              !c.data.visit_buyer &&
              !c.data.visit_seller &&
              row(t`回复或调整预约`, () =>
                confirm(
                  t`回复或调整预约`,
                  "bookingReply",
                  { appointment_revision: appointment.revision },
                  undefined,
                  [
                    {
                      key: "decision",
                      label: t`预约回复`,
                      options: [
                        ...(appointment.status === "confirmed" || appointment[`${c.side}_confirmed`]
                          ? []
                          : [{ value: "confirm", label: t`确认时间` }]),
                        { value: "counter", label: t`提出改期` },
                        { value: "cancel", label: t`取消预约` },
                      ],
                      required: true,
                    },
                    ...fields(["time"]).map((f) => ({
                      ...f,
                      when: { key: "decision", value: "counter" },
                    })),
                  ],
                ),
              )}
            {appointment.status === "confirmed" && c.side === "buyer" && !c.data.visit_buyer && (
              <>
                <p>{t`看完这套房，下一步呢？`}</p>
                {(
                  [
                    ["discuss", t`继续谈`],
                    ["skip", t`不合适，继续找`],
                    ["pause", t`暂时停找`],
                    ["report", t`反馈成交，去核价`],
                    ["finish", t`更多（结束寻找）`],
                  ] as const
                ).map(([followup, label]) => (
                  <div key={followup}>
                    {row(label, () =>
                      confirm(
                        label,
                        "visit",
                        {
                          followup,
                          text: label,
                          appointment_revision: appointment.revision,
                          consent: followup === "finish",
                        },
                        followup === "finish" ? t`结束这条需求的推荐，保留现有预约。` : undefined,
                      ),
                    )}
                  </div>
                ))}
              </>
            )}
            {appointment.status === "confirmed" &&
              c.side === "seller" &&
              !c.data.visit_seller &&
              row(t`记录接待反馈`, () =>
                confirm(
                  t`记录接待反馈`,
                  "visit",
                  { appointment_revision: appointment.revision },
                  undefined,
                  fields(["text"]),
                ),
              )}
            {c.data.followup === "report" && <p>{t`请双方分别核对签约房屋和总价。`}</p>}
          </>
        )}
      </section>
    </>
  );
}
