/**
 * How the delivery of this repository went, in numbers. It only reads GitHub, with `gh`. What each
 * number means: docs/agents/measures.md
 *
 *   pnpm measures                                    the last seven full days
 *   pnpm measures --from 2027-01-04 --to 2027-01-10  these days, both included, in UTC
 *   pnpm measures --file measures.json               also write them to a file
 *   pnpm measures --send measures.json               send such a file to the telemetry backend
 *
 * The workflow in .github/workflows/measures.yml runs it every Monday.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { count, requiredChecks } from "./measures/count";
import { readFacts, runGh } from "./measures/github";
import { choosePeriod, dayOf, lastDay } from "./measures/period";
import { type Report, toMarkdown } from "./measures/report";

function measure(from?: string, to?: string, file?: string) {
  const period = choosePeriod(new Date(), from, to);
  const required = requiredChecks(
    readFileSync(
      join(import.meta.dirname, "../.github/rulesets/main.json"),
      "utf8",
    ),
  );
  let calls = 0;
  const facts = readFacts((args) => {
    calls++;
    return runGh(args);
  }, period);
  const report: Report = {
    repository: facts.repository,
    from: dayOf(period.from),
    to: lastDay(period),
    measures: count(facts, period, required),
  };
  const text = toMarkdown(report);
  console.log(text);
  // Not on stdout, which is the result
  console.error(`\nCalls to GitHub: ${calls}`);
  // The page of the run, in a workflow
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${text}\n`);
  if (file) writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
}

async function sendFile(file: string) {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) {
    console.log(
      "Nothing was sent: OTEL_EXPORTER_OTLP_ENDPOINT is not set, so there is no telemetry backend",
    );
    return;
  }
  const report = JSON.parse(readFileSync(file, "utf8")) as Report;
  // Loaded only here, because the numbers themselves need no package
  const { send } = await import("./measures/send");
  console.log(`Sent to the telemetry backend: ${await send(report)} numbers`);
}

try {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      to: { type: "string" },
      file: { type: "string" },
      send: { type: "string" },
    },
  });
  if (values.send !== undefined) await sendFile(values.send);
  else measure(values.from, values.to, values.file);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  // The first line of this is what GitHub shows on the page of the run
  console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : ""}${message}`);
  process.exitCode = 1;
}
