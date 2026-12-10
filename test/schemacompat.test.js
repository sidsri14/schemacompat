import test from "node:test";
import assert from "node:assert/strict";
import {
  normaliseSchema,
  diffSchemas,
  countBySeverity,
  scoreOf,
  formatReport,
  ruleSummary,
  stripBom,
} from "../src/index.js";

const base = () => ({
  required: ["id", "amount"],
  properties: {
    id: { type: "string" },
    amount: { type: "integer" },
    currency: { type: "string", enum: ["INR", "USD", "EUR"] },
    note: { type: "string" },
  },
});

const rule = (report, id) => report.findings.filter((f) => f.rule === id).length;

test("an unchanged schema is compatible", () => {
  const report = diffSchemas(base(), base());
  assert.equal(report.findings.length, 0);
  assert.equal(report.compatible, true);
  assert.equal(report.score, 100);
});

test("adding an optional field is compatible", () => {
  const next = base();
  next.properties.channel = { type: "string" };
  const report = diffSchemas(base(), next);
  assert.equal(report.findings.length, 0);
  assert.deepEqual(report.added, ["channel"]);
});

test("adding a required field with a default is compatible", () => {
  const next = base();
  next.required.push("version");
  next.properties.version = { type: "integer", default: 1 };
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C002"), 0);
  assert.equal(report.compatible, true);
});

test("C001 flags removal of a required field", () => {
  const next = base();
  delete next.properties.amount;
  next.required = next.required.filter((r) => r !== "amount");
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C001"), 1);
  assert.equal(report.compatible, false);
});

test("C001 does not fire when an optional field is removed", () => {
  const next = base();
  delete next.properties.note;
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C001"), 0);
  assert.deepEqual(report.removed, ["note"]);
});

test("C002 flags a new required field without a default", () => {
  const next = base();
  next.required.push("tenantId");
  next.properties.tenantId = { type: "string" };
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C002"), 1);
  assert.match(report.findings.find((f) => f.rule === "C002").message, /tenantId/);
});

test("C003 flags a type change", () => {
  const next = base();
  next.properties.amount = { type: "string" };
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C003"), 1);
  assert.match(report.findings.find((f) => f.rule === "C003").message, /integer → string/);
});

test("C004 flags a removed enum value", () => {
  const next = base();
  next.properties.currency = { type: "string", enum: ["INR", "USD"] };
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C004"), 1);
  assert.match(report.findings.find((f) => f.rule === "C004").message, /EUR/);
});

test("C005 flags an optional field becoming required", () => {
  const next = base();
  next.required.push("note");
  const report = diffSchemas(base(), next);
  assert.equal(rule(report, "C005"), 1);
  assert.equal(report.findings.find((f) => f.rule === "C005").severity, "medium");
});

test("nested objects are compared by dotted path", () => {
  const prev = { required: ["a"], properties: { a: { type: "object", properties: { b: { type: "string" } } } } };
  const next = { required: ["a"], properties: { a: { type: "object", properties: { b: { type: "integer" } } } } };
  const report = diffSchemas(prev, next);
  assert.equal(rule(report, "C003"), 1);
  assert.match(report.findings[0].message, /a\.b/);
});

test("normaliseSchema marks nested required fields", () => {
  const schema = normaliseSchema({
    required: ["a"],
    properties: { a: { type: "object", properties: { b: { type: "string", required: true } } } },
  });
  assert.equal(schema.fields.get("a").required, true);
  assert.equal(schema.fields.get("a.b").required, true);
});

test("normaliseSchema rejects malformed schemas", () => {
  assert.throws(() => normaliseSchema(null), TypeError);
  assert.throws(() => normaliseSchema({ required: "id" }), /required must be an array/);
  assert.throws(() => normaliseSchema({ properties: [] }), /properties must be an object/);
  assert.throws(() => normaliseSchema({ properties: { a: { type: "money" } } }), /unknown type/);
});

test("several breaks are reported together", () => {
  const next = base();
  delete next.properties.amount;
  next.required = ["id", "note"];
  next.properties.id = { type: "integer" };
  const report = diffSchemas(base(), next);
  const rules = new Set(report.findings.map((f) => f.rule));
  assert.ok(rules.has("C001"));
  assert.ok(rules.has("C003"));
  assert.ok(rules.has("C005"));
  assert.equal(report.compatible, false);
});

test("scoring and counts follow severity weights", () => {
  assert.equal(scoreOf([]), 100);
  assert.equal(scoreOf([{ severity: "high" }]), 90);
  assert.deepEqual(countBySeverity([{ severity: "medium" }, { severity: "low" }]), { high: 0, medium: 1, low: 1 });
});

test("formatReport states compatibility and each rule", () => {
  const next = base();
  delete next.properties.amount;
  next.required = ["id"];
  const text = formatReport(diffSchemas(base(), next));
  assert.match(text, /compatible=false/);
  assert.match(text, /C001/);
  assert.match(text, /fix:/);
});

test("ruleSummary lists five rules in order", () => {
  const rules = ruleSummary();
  assert.equal(rules.length, 5);
  assert.deepEqual(rules.map((r) => r.id), ["C001", "C002", "C003", "C004", "C005"]);
});

test("stripBom removes a leading UTF-8 BOM so JSON.parse accepts the file", () => {
  assert.equal(stripBom("\uFEFF{}"), "{}");
  assert.equal(stripBom("{}"), "{}");
  assert.deepEqual(JSON.parse(stripBom("\uFEFF{\"a\":1}")), { a: 1 });
});

test("invalid input throws", () => {
  assert.throws(() => diffSchemas(null, {}), TypeError);
  assert.throws(() => diffSchemas({}, "x"), TypeError);
});
