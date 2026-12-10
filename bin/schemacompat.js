#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { diffSchemas, formatReport, ruleSummary, stripBom } from "../src/index.js";

function usage() {
  console.log(`schemacompat - classify an event-schema change as breaking or compatible

usage:
  schemacompat diff <previous.json> <next.json> [--json] [--fail-on-breaking]
  schemacompat check <pairs.ndjson> [--json] [--fail-on-breaking]
  schemacompat rules
`);
}

const [, , command, ...rest] = process.argv;

if (command === "rules") {
  for (const r of ruleSummary()) console.log(`${r.id} ${r.severity.padEnd(6)} ${r.title}`);
  process.exit(0);
}

const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));

function readJson(path) {
  try {
    return JSON.parse(stripBom(readFileSync(path, "utf8")));
  } catch (err) {
    console.error(`schemacompat: cannot read ${path}: ${err.message}`);
    process.exit(2);
  }
}

if (command === "diff") {
  if (args.length !== 2) {
    usage();
    process.exit(2);
  }
  const [prevPath, nextPath] = args;
  const report = { ...diffSchemas(readJson(prevPath), readJson(nextPath), { name: nextPath }), previous: prevPath, next: nextPath };
  console.log(flags.has("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
  process.exit(flags.has("--fail-on-breaking") && !report.compatible ? 1 : 0);
}

if (command === "check") {
  if (args.length !== 1) {
    usage();
    process.exit(2);
  }
  const target = args[0];
  let text;
  try {
    text = readFileSync(target, "utf8");
  } catch (err) {
    console.error(`schemacompat: cannot read ${target}: ${err.message}`);
    process.exit(2);
  }
  const reports = [];
  const errors = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const l = stripBom(line).trim();
    if (l === "") return;
    try {
      const pair = JSON.parse(l);
      reports.push(diffSchemas(pair.previous, pair.next, { name: pair.name ?? `pair-${i + 1}` }));
    } catch (err) {
      errors.push({ line: i + 1, error: err.message });
    }
  });
  if (reports.length === 0) {
    console.error(`schemacompat: no usable pairs in ${target}`);
    process.exit(2);
  }
  const breaking = reports.filter((r) => !r.compatible);
  if (flags.has("--json")) {
    console.log(JSON.stringify({ schema: "schemacompat/run/v1", pairs: reports.length, breaking: breaking.length, reports, errors }, null, 2));
  } else {
    for (const r of reports) {
      console.log(formatReport(r));
      console.log("");
    }
    console.log(`pairs=${reports.length} breaking=${breaking.length}`);
    for (const e of errors) console.log(`skipped line ${e.line}: ${e.error}`);
  }
  process.exit(flags.has("--fail-on-breaking") && breaking.length > 0 ? 1 : 0);
}

usage();
process.exit(2);
