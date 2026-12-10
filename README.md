# schemacompat

Compare two versions of an event schema and say whether the change is safe to
deploy. It answers the question that gets skipped in a hurry: *will this break the
producers or the consumers already running?*

Two directions matter and they are not symmetric:

- **backward** — a reader on the new schema can read data written by the old one
- **forward** — an old reader can read data written by the new one

Removing a required field breaks readers' assumptions; adding a required field
breaks writers, because they will never send it.

## Run

Node 20+, no dependencies:

```sh
node bin/schemacompat.js diff <previous.json> <next.json>
node bin/schemacompat.js check <pairs.ndjson> [--json] [--fail-on-breaking]
node bin/schemacompat.js rules
```

`check` reads one `{"name": …, "previous": …, "next": …}` per line. Exit code 1 with
`--fail-on-breaking`, so it can gate a schema-registry publish.

## Schema shape

A deliberately small subset of JSON Schema:

```json
{"required":["id","amount"],
 "properties":{"id":{"type":"string"},
               "amount":{"type":"integer"},
               "currency":{"type":"string","enum":["INR","USD"]},
               "note":{"type":"string"}}}
```

Nested objects are compared by dotted path (`a.b`). `default` marks a field as safe
to add.

## Rules

| id | severity | classifies |
|---|---|---|
| C001 | high | a **required** field was removed |
| C002 | high | a new **required** field with no `default` |
| C003 | high | a field's `type` changed |
| C004 | medium | an `enum` lost values |
| C005 | medium | an optional field became required with no default |

Removing an *optional* field is reported in `removed` but is not a finding — old
readers already tolerated its absence.

## Example

```sh
$ node bin/schemacompat.js diff examples/v1.json examples/v2.json
schemacompat schemacompat/report/v1 name=examples/v2.json added=1 removed=2
compatible=false score=65 high=3 medium=1 low=0
HIGH C001 Required field removed
  why: removed required field(s) amount, …
HIGH C002 Required field added without a default
  why: added required field(s) tenantId with no default, …
HIGH C003 Field type changed
  why: type changed for id (string → integer)
MEDIUM C004 Enum value removed
  why: currency lost enum value(s) USD
```

## Tests

```sh
npm test
```

18 tests cover unchanged and safely-extended schemas, each rule firing and its
exemptions (optional removal, required-with-default), nested dotted paths, multiple
simultaneous breaks, malformed schema rejection, BOM tolerance, scoring and
formatting. A real bug was caught while verifying the CLI: files written by Windows
editors carry a UTF-8 BOM, and `JSON.parse` refused them — now stripped in the
library with a regression test.

## Limits

- A small JSON-Schema subset: no `oneOf`/`anyOf`, no `$ref`, no unions, no pattern
  or numeric bounds.
- Type compatibility is exact equality, so widening `integer` → `number` is reported
  as a change even though many readers tolerate it.
- No default-value analysis beyond presence.
- Says nothing about wire format (Avro IDs, Protobuf field numbers) or about whether
  producers and consumers are deployed at the same time.

## License

MIT
