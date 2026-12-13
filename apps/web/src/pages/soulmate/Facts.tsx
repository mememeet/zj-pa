import type { ReactNode } from "react";

export function Facts({ values, empty = null }: { values: readonly unknown[]; empty?: ReactNode }) {
  const items = values.filter(
    (value) => (typeof value === "string" && value.length > 0) || typeof value === "number",
  );
  if (!items.length) return empty;
  return (
    <span className="sm-facts">
      {items.map((value, index) => (
        <span key={`${String(value)}:${index}`}>{String(value)}</span>
      ))}
    </span>
  );
}
