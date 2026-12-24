import { useLingui } from "@lingui/react/macro";
import { COMMUNITY_CHARTER } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { useState } from "react";

export function CharterRules() {
  const { t } = useLingui();
  const charter = COMMUNITY_CHARTER;
  const [expanded, setExpanded] = useState<number[]>([]);
  const full = expanded.length === charter.rules.length;
  return (
    <>
      <p className="whitespace-pre-line">{charter.shortText}</p>
      <ol className="id-rules">
        {charter.rules.map(({ index, title, detail }) => (
          <li key={index}>
            <details
              open={expanded.includes(index)}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setExpanded((prev) => {
                  if (open === prev.includes(index)) return prev;
                  return open ? [...prev, index] : prev.filter((n) => n !== index);
                });
              }}
            >
              <summary>{title}</summary>
              <p>{detail}</p>
            </details>
          </li>
        ))}
      </ol>
      {full && <p className="whitespace-pre-line">{charter.closing}</p>}
      <Button
        variant="outline"
        onClick={() => setExpanded(full ? [] : charter.rules.map((r) => r.index))}
      >
        {full ? t`收起完整公约` : t`查看完整公约`}
      </Button>
    </>
  );
}
