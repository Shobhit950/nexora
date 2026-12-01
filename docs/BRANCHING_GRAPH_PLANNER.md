# Nexora Branching Graph Planner

Branching allows a workflow to take a different path depending on its data. The condition evaluator answers a true or false question about JSON. The Phase 5E Part 1 planner uses that answer to select an outgoing edge and determine the next node. The planner produces a path without running node executors.

## Graph contract

The offline graph uses the existing `nodes` and `edges` arrays. Nodes have a stable `id`, a `type`, a visual `position`, and a `data` object. An edge identifies its `id`, `source`, and `target`. Condition nodes use `type: "condition"` with a [condition definition](CONDITION_EVALUATION.md) as their data. For example, a node and one of its outgoing edges can be written as follows.

```json
{
  "id": "order-amount",
  "type": "condition",
  "position": { "x": 120, "y": 0 },
  "data": {
    "field": "data.order.amount",
    "operator": "greaterThan",
    "value": 50000
  }
}
```

```json
{
  "id": "amount-true",
  "source": "order-amount",
  "sourceHandle": "true",
  "target": "transform"
}
```

The labels are the exact strings `"true"` and `"false"` in `sourceHandle`, compatible with named React Flow output handles. Each label may have at most one edge. If the selected label has no edge, the path ends at the Condition node. A Condition with zero outgoing edges still evaluates once, then terminates on either result. Ordinary nodes have at most one outgoing edge. Their handles may be omitted, null, or an existing unreserved handle name.

## Validation and topology

The planner requires exactly one Manual Trigger or offline Webhook Trigger and every node must be reachable from it. It validates node configurations, duplicate IDs, edge endpoint references, handle labels, and incoming and outgoing edge counts. A depth-first traversal checks for cycles, including those in disconnected components. The trigger must have no predecessor. Validation applies to the entire graph, including nodes on paths that the eventual plan excludes.

Linear workflows and multiple Condition nodes are supported. Each node has at most one incoming edge, which means both direct reconvergence and joins after ordinary nodes are rejected. Ordinary fan-out and parallel execution are outside the contract. Traversal follows edges. Graph array order and node positions have no effect on a successful plan.

The graph retains Nexora's limits of 100 nodes and 200 edges. The standalone entry point also checks the full graph against a 2 MiB compact JSON budget and the mapping library's 24-level JSON depth limit. That additional depth limit counts the graph envelope around node configurations.

## Plan using real data

`startBranchPlan(graph)` validates the graph and returns a step. The caller receives one of these step kinds.

| Kind | How to use it |
| --- | --- |
| `node` | Contains a node ID and type. The caller can perform that node's work, then call `advance()`. Planning itself performs no node work. |
| `condition` | Call `advance(currentData)` with the data available at this point in the workflow. Omitting it returns `MISSING_CONDITION_INPUT`. JSON null is a supplied value. |
| `complete` | Contains selected node IDs in edge order, ordered condition decisions with the selected edge or null, and excluded node IDs sorted by ID. |
| `error` | Contains a stable code and sanitized message, with a node or edge ID where available. Condition failures include the existing structured evaluator error. |

For a path such as Manual Trigger → Condition → HTTP Request → Condition, the second decision receives the workflow value produced after the HTTP Request. The caller must supply that value explicitly. The planner holds the selected path and decisions, so it can advance without remembering or guessing node outputs. If a caller supplies no data or corrects an invalid value, it can call `advance` again on the same condition step. Only the selected Condition nodes get evaluated.

The planner rejects unsafe JSON objects before inspecting their fields. Condition evaluation uses the existing strict schemas and own-property field resolver. Validation and planning leave the original graph and input intact. Errors carry fixed messages with stable locations, without payload values or stack traces.

## Offline demonstration and tests

The demo plans a manual trigger followed by a condition that selects Transform for an order amount above 50,000 and Delay otherwise. Both examples supply fixture data at the condition step.

| Order amount | Decision | Selected node IDs | Excluded node IDs |
| --- | --- | --- | --- |
| 75,000 | `true` via `amount-true` | `start`, `order-amount`, `transform` | `delay` |
| 20,000 | `false` via `amount-false` | `start`, `order-amount`, `delay` | `transform` |

Run these commands from `backend` in PowerShell.

```powershell
npm.cmd run build
node dist/branching/examples/branching.demo.js
node --test dist/branching/__tests__/branching.test.js dist/conditions/__tests__/condition.test.js
npm.cmd test
```

The existing npm test script covers the mapping and other database-independent backend suites. The planner, condition tests, and demo also run directly without a database.

## Future engine and editor integration

The execution engine can drive the steps by completing each selected ordinary node and supplying current data at each Condition node. It will need to validate saved Condition node configurations, accept and preserve named React Flow branch handles, and integrate cancellation and branch diagnostics into execution. A completed plan's excluded node IDs can later become skipped-node records with a reason such as `branch_not_selected`. Skipped nodes will need a reporting contract that avoids assigning execution timestamps or outputs to nodes that never ran. The current execution report and history formats remain the contracts for existing workflow runs.
