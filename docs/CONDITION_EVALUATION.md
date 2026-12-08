# Nexora Condition Evaluation

The Phase 5C Part 1 evaluator checks a declarative rule against workflow JSON and returns a boolean or a structured error. It works with mapped fields, HTTP response data, and webhook event data using the same safe resolver as the mapping library.

## Compare a field

Call `evaluateCondition(input, config)` from `backend/src/conditions/evaluate-condition.ts`. For an input of `{"data":{"order":{"amount":75000}}}`, this rule returns `{"result":true}`.

```json
{
  "field": "data.order.amount",
  "operator": "greaterThan",
  "value": 50000
}
```

The resolver accepts dot-separated property names, explicit zero-based array indexes such as `data.orders[0].amount`, and `$` for the whole input. A path can contain at most 256 characters and 24 segments. Field access is limited to the input's own JSON data properties.

| Operators | Operand rules |
| --- | --- |
| `equals`, `notEquals` | Both values must have the same scalar type. Strings use exact, case-sensitive equality. Numbers compare numerically, booleans compare as booleans, and null compares with null. |
| `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual` | Both values must be finite JSON numbers. |
| `exists`, `notExists` | Check whether the field is present. Omit `value`. A field containing null, false, zero, an empty string, an array, or an object counts as present. |

Comparing a number to a numeric string or a boolean to zero returns `TYPE_MISMATCH`. Arrays and objects can be checked for presence. Equality compares scalar values only. A comparison that requires a value returns `MISSING_FIELD` when its field is absent.

## Combine conditions

Use a nonempty `conditions` array with `operator: "AND"` or `operator: "OR"`. `AND` is true when all children are true. `OR` is true when at least one child is true. Groups can contain individual comparisons and other groups.

```json
{
  "operator": "AND",
  "conditions": [
    { "field": "data.order.amount", "operator": "greaterThan", "value": 50000 },
    { "field": "data.customer.email", "operator": "exists" },
    { "field": "data.order.status", "operator": "equals", "value": "paid" }
  ]
}
```

A paid order of ₹75,000 with a customer email returns `{"result":true}`. A paid order of exactly ₹50,000 with an email returns `{"result":false}`. The email condition checks presence. Email format and currency conversion belong to the caller.

Evaluation visits children from left to right, including children after a group's boolean outcome is known. The first evaluation error stops the check. This keeps a type mismatch visible even when an earlier child was enough to determine the group's boolean outcome.

## Validation and errors

The configuration uses strict Zod schemas. Supported fields and operators are explicit. The entire configuration is limited to 16 KiB of compact UTF-8 JSON, five nested group levels including the root group, and 50 comparisons across all groups. The input uses the mapping resolver's 128 KiB limit and 24-level JSON depth limit.

The shared path parser rejects `__proto__`, `constructor`, and `prototype`. The JSON safety checks reject accessors, proxies, cycles, unsafe object keys, and values outside JSON. Rules contain no expressions, and evaluation leaves workflow data and rule definitions intact.

A failed check returns `{ "error": { "code": "...", "message": "...", "conditionPath": [] } }`. Messages use fixed text. The path locates the offending condition by zero-based child positions. For example, `[1, 0]` identifies the first child of the second group in a root group. An empty path identifies the root or an error with the overall configuration.

## Run offline

From `backend` in PowerShell:

```powershell
npm.cmd run build
node dist/conditions/examples/condition.demo.js
node --test dist/conditions/__tests__/condition.test.js
npm.cmd test
```

The focused test command runs the condition suite. The npm test command includes this suite and the other database-independent backend tests.

## Use in a saved workflow

Set a `condition` node's `data` to a definition from this guide. The engine evaluates the JSON from the preceding node and follows the matching `true` or `false` source handle. An absent selected edge ends the run successfully with the current JSON. An evaluation error fails the Condition step. See the [branching graph contract](BRANCHING_GRAPH_PLANNER.md) for graph and editor details.
