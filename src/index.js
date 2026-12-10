// Event-schema compatibility: is this change safe to deploy?
//
// Two directions matter and they are not the same:
//   backward  — a reader on the new schema can read old data
//   forward   — a reader on the old schema can read new data
//
// Removing a required field breaks old readers' assumptions about ordering and
// payload size; adding a required field breaks old writers, who will not send it.
// This checker classifies a change against both directions and names the rule that
// caught it. It works on a small declared schema, not on Avro/Protobuf internals —
// see the README limits.

const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null", "any"]);

/** Windows editors prepend a UTF-8 BOM; JSON.parse rejects it. */
export function stripBom(text) {
  return typeof text === "string" && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function normaliseSchema(raw, label = "schema") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError(`${label} must be an object`);
  const required = raw.required ?? [];
  if (!Array.isArray(required)) throw new TypeError(`${label}: required must be an array`);
  const properties = raw.properties ?? {};
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    throw new TypeError(`${label}: properties must be an object`);
  }

  const fields = new Map();
  const walk = (props, prefix) => {
    for (const [name, spec] of Object.entries(props)) {
      if (!spec || typeof spec !== "object") throw new TypeError(`${label}: field ${name} must be an object`);
      const path = prefix ? `${prefix}.${name}` : name;
      const type = String(spec.type ?? "any");
      if (!TYPES.has(type)) throw new TypeError(`${label}: field ${path} has unknown type ${JSON.stringify(spec.type)}`);
      fields.set(path, {
        path,
        type,
        required: required.includes(path) || spec.required === true,
        hasDefault: spec.default !== undefined,
        enumValues: Array.isArray(spec.enum) ? spec.enum.map(String) : null,
      });
      if (spec.properties) walk(spec.properties, path);
    }
  };
  walk(properties, "");
  return { name: label, fields };
}

export const RULES = [
  {
    id: "C001",
    severity: "high",
    title: "Required field removed",
    test(ctx) {
      const removed = ctx.removed.filter((f) => f.required);
      if (removed.length === 0) return null;
      return `removed required field(s) ${removed.map((f) => f.path).join(", ")}, so new readers lose data old producers always sent`;
    },
    fix: "Deprecate first: keep the field, stop requiring it, and remove it once no producer sends it.",
  },
  {
    id: "C002",
    severity: "high",
    title: "Required field added without a default",
    test(ctx) {
      const added = ctx.added.filter((f) => f.required && !f.hasDefault);
      if (added.length === 0) return null;
      return `added required field(s) ${added.map((f) => f.path).join(", ")} with no default, so existing producers immediately fail validation`;
    },
    fix: "Add the field as optional, or give it a default, then require it in a later version.",
  },
  {
    id: "C003",
    severity: "high",
    title: "Field type changed",
    test(ctx) {
      if (ctx.typeChanged.length === 0) return null;
      return `type changed for ${ctx.typeChanged.map((c) => `${c.path} (${c.from} → ${c.to})`).join(", ")}`;
    },
    fix: "Add a new field with the new type and migrate readers, rather than changing one in place.",
  },
  {
    id: "C004",
    severity: "medium",
    title: "Enum value removed",
    test(ctx) {
      const narrowed = ctx.enumNarrowed;
      if (narrowed.length === 0) return null;
      return narrowed.map((c) => `${c.path} lost enum value(s) ${c.removed.join(", ")}`).join("; ");
    },
    fix: "Keep the old values readable, or map them explicitly before dropping them.",
  },
  {
    id: "C005",
    severity: "medium",
    title: "Optional field became required",
    test(ctx) {
      const tightened = ctx.becameRequired.filter((f) => !f.hasDefault);
      if (tightened.length === 0) return null;
      return `${tightened.map((f) => f.path).join(", ")} became required with no default; producers that omitted it now fail`;
    },
    fix: "Default the field when absent, or keep it optional for one more version.",
  },
];

const WEIGHT = { high: 10, medium: 5, low: 2 };

export function diffSchemas(previous, next, { name = "event" } = {}) {
  const before = normaliseSchema(previous, `${name} previous`);
  const after = normaliseSchema(next, `${name} next`);

  const added = [];
  const removed = [];
  const typeChanged = [];
  const enumNarrowed = [];
  const becameRequired = [];

  for (const [path, field] of after.fields) {
    const old = before.fields.get(path);
    if (!old) {
      added.push(field);
      continue;
    }
    if (old.type !== field.type) typeChanged.push({ path, from: old.type, to: field.type });
    if (old.enumValues && field.enumValues) {
      const lost = old.enumValues.filter((v) => !field.enumValues.includes(v));
      if (lost.length > 0) enumNarrowed.push({ path, removed: lost });
    }
    if (!old.required && field.required) becameRequired.push(field);
  }
  for (const [path, field] of before.fields) {
    if (!after.fields.has(path)) removed.push(field);
  }

  const ctx = { added, removed, typeChanged, enumNarrowed, becameRequired };
  const findings = [];
  for (const rule of RULES) {
    const message = rule.test(ctx);
    if (message) {
      findings.push({ rule: rule.id, severity: rule.severity, title: rule.title, message, fix: rule.fix });
    }
  }

  const breaking = findings.some((f) => f.severity === "high");
  return {
    schema: "schemacompat/report/v1",
    name,
    added: added.map((f) => f.path),
    removed: removed.map((f) => f.path),
    findings,
    counts: countBySeverity(findings),
    score: scoreOf(findings),
    compatible: !breaking,
    pass: !breaking,
  };
}

export function countBySeverity(findings) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

export function scoreOf(findings) {
  const penalty = findings.reduce((sum, f) => sum + (WEIGHT[f.severity] ?? 0), 0);
  return Math.max(0, 100 - penalty);
}

export function formatReport(report) {
  const lines = [
    `schemacompat ${report.schema} name=${report.name} added=${report.added.length} removed=${report.removed.length}`,
    `compatible=${report.compatible} score=${report.score} high=${report.counts.high} medium=${report.counts.medium} low=${report.counts.low}`,
  ];
  for (const f of report.findings) {
    lines.push(`${f.severity.toUpperCase()} ${f.rule} ${f.title}`);
    lines.push(`  why: ${f.message}`);
    lines.push(`  fix: ${f.fix}`);
  }
  if (report.findings.length === 0) lines.push("no compatibility breaks");
  return lines.join("\n");
}

export function ruleSummary() {
  return RULES.map((r) => ({ id: r.id, severity: r.severity, title: r.title }));
}
