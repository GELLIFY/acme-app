import type { Measure } from "./count";

/** What `--file` writes and `--send` reads. Days are in UTC, and both count. */
export type Report = {
  repository: string;
  from: string;
  to: string;
  measures: Measure[];
};

export function duration(seconds: number): string {
  const units = [
    ["d", 86400],
    ["h", 3600],
    ["min", 60],
    ["s", 1],
  ] as const;
  let rest = Math.round(seconds);
  const parts = units.map(([unit, size]) => {
    const amount = Math.floor(rest / size);
    rest -= amount * size;
    return { amount, text: `${amount} ${unit}` };
  });
  const first = parts.findIndex(({ amount }) => amount > 0);
  if (first < 0) return "0 s";
  return parts
    .slice(first, first + 2)
    .filter(({ amount }) => amount > 0)
    .map(({ text }) => text)
    .join(" ");
}

function show(measure: Measure): string {
  if (!("values" in measure)) return `not known: ${measure.reason}`;
  const { unit, values, each } = measure;
  const value = (key: string) => values[key] ?? Number.NaN;
  const found = Object.entries(each);
  if (unit === "count") {
    const names = found.map(([name]) => name).join(", ");
    return `${value("count")}${names && ` (${names})`}`;
  }
  if (unit === "ratio") return `${Math.round(value("share") * 1000) / 10}%`;
  if (unit === "rounds") {
    const rounds = found.map(([name, round]) => `${name}: ${round}`).join(", ");
    return `median ${value("median")}, most ${value("most")}, ${value("reached_three")} reached three (${rounds})`;
  }
  const [slowest] = found.find(([, time]) => time === value("slowest")) ?? [];
  return `median ${duration(value("median"))}, slowest ${duration(value("slowest"))} (${slowest})`;
}

/** A Markdown table, which GitHub shows in the run's summary and a terminal shows in columns. */
export function toMarkdown({ repository, from, to, measures }: Report) {
  const rows = [
    ["Measure", "Value", "Counted on"],
    ...measures.map((measure) => [
      measure.label,
      show(measure),
      measure.cases ? measure.of : "-",
    ]),
  ];
  const widths = [0, 1, 2].map((column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (cells: string[]) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  const [head = [], ...body] = rows;
  return [
    `## How the delivery of ${repository} went, ${from} to ${to}`,
    "",
    line(head),
    line(widths.map((width) => "-".repeat(width))),
    ...body.map(line),
    "",
    "Days are in UTC, and both count. What each number means: docs/agents/measures.md",
  ].join("\n");
}
