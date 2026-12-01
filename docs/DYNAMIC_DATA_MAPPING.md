# Nexora Dynamic Data Mapping

HTTP responses and webhook events often wrap the fields a workflow needs. A response might put a title at `http.body.title`. A webhook might put a customer name at `data.customer.name`. Phase 5D Part 1 adds a standalone library that reads those values and copies them to named output fields using a JSON configuration.

## Reading a field

Call `resolveField(input, source)` from `backend/src/mapping/field-path.ts`. It returns `{ ok: true, found: true, value }` when the path exists and `{ ok: true, found: false }` when a property, array element, or matching container is absent. An existing JSON null is still found. Invalid paths and invalid JSON return `{ ok: false, error }`.

| Syntax | What it reads |
| --- | --- |
| `text` | A property on the root object. |
| `http.body.title` or `http.body.id` | A nested property in an HTTP response. |
| `data.customer.name` | A nested property in webhook data. |
| `data.orders[0].amount` | An object property within the first array element. |
| `[1][0]` | An element in a two-dimensional root array. |
| `$` | The entire input, including a primitive, array, or null. |

Property names start with an ASCII letter or underscore. Later characters can also be digits or hyphens. Use a dot before each subsequent property name. Array indexes use brackets, are zero-based, and must be whole decimal integers from 0 through 4,294,967,294 without leading zeros. A source can start with a property or an index. The root marker `$` stands alone. Each path is limited to 256 characters and 24 property or index segments. Keys requiring quotes or escapes, wildcards, filters, and expressions are outside the grammar.

## Mapping fields

Call `mapFields(input, config)` from `backend/src/mapping/map-fields.ts`. The configuration accepts one to 50 rules. Each rule has a `source` and a `target`. Targets contain dot-separated object properties. Arrays can be copied as values. Array elements are read-only as path segments.

```json
{
  "output": "replace",
  "onMissing": "error",
  "mappings": [
    { "source": "http.body.title", "target": "taskTitle" },
    { "source": "http.body.completed", "target": "isCompleted" },
    { "source": "http.body.customer.name", "target": "customerName" }
  ]
}
```

| Option | Behavior |
| --- | --- |
| `output: "merge"` | Default. Begins with a copy of the input object. A rule can replace the exact destination field it names. Other fields are preserved. |
| `output: "replace"` | Starts with an empty object. Use it to project selected fields or to map a root array or primitive. |
| `onMissing: "error"` | Default. A missing source returns `MISSING_SOURCE` without a partial result. |
| `onMissing: "skip"` | Skips a missing source and leaves its destination untouched. A source containing explicit null still gets copied. |

All rules read from the original input. Later rules cannot read fields created by earlier rules. A target such as `task.details.title` creates missing parent objects. A write through an existing array, primitive, or null returns `TARGET_CONFLICT`. Duplicate targets return `DUPLICATE_TARGET`. Overlapping targets such as `task` and `task.title` conflict regardless of rule order. A successful mapping returns `{ ok: true, output }` with an object detached from the input.

## Offline demonstration

The fixture has this input.

```json
{
  "http": {
    "body": {
      "title": "delectus aut autem",
      "completed": false,
      "customer": { "name": "rahul" }
    }
  }
}
```

With the replace configuration above, the result is:

```json
{
  "taskTitle": "delectus aut autem",
  "isCompleted": false,
  "customerName": "rahul"
}
```

Run the demo and the database-independent test suite from `backend` in PowerShell:

```powershell
npm.cmd run mapping:demo
npm.cmd test
```

To run just the mapping tests:

```powershell
npm.cmd run build
node --test dist/mapping/__tests__/mapping.test.js
```

## Validation and limits

The module reuses `WorkflowJsonValue` and the existing safe workflow JSON validation. The path parser rejects `__proto__`, `prototype`, and `constructor`. Field reads use own enumerable data descriptors. Accessors, proxies, sparse arrays, class instances, and non-JSON values are rejected by the library entry points. Target writes define own properties. There is no evaluation of expressions or JavaScript.

The library limits compact UTF-8 JSON input and output to 128 KiB each and configuration to 32 KiB. Input and output can nest up to 24 levels. The library's budget includes wrapper fields and copied values. Any caller that sends the result to an existing API or HTTP Request node still needs to honor that boundary's size limits. Strict Zod schemas cover field references, rules, configuration, results, and errors. Errors carry a stable `code` and a safe `message`, with a zero-based `ruleIndex` and `field` when a specific rule is responsible.

## Future workflow integration

An HTTP Request integration could read from `http.body` and map fields into a later request's validated body. A webhook integration could map business data from `data` and event metadata from `event`. A future Transform integration could map a nested source such as `data.customer.name` to the top-level `text` field before using the existing text transform. Future Condition nodes can use the same resolver and distinguish absent fields from explicit null.

The current Transform executor still reads top-level `text`. These utilities run through the standalone demo and tests. Node configuration, editor controls, runtime wiring, and node-specific input validation belong to the integration phase.
