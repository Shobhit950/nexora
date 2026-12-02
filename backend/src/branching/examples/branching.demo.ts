import { startBranchPlan } from '../branch-planner';
import type { BranchingGraph } from '../branching.schema';

const position = { x: 0, y: 0 };
const graph = {
  nodes: [
    { id: 'start', type: 'manualTrigger', position, data: {} },
    { id: 'order-amount', type: 'condition', position, data: { field: 'data.order.amount', operator: 'greaterThan', value: 50_000 } },
    { id: 'transform', type: 'transform', position, data: { operation: 'uppercase' } },
    { id: 'delay', type: 'delay', position, data: { durationMs: 1_000 } },
  ],
  edges: [
    { id: 'start-to-condition', source: 'start', target: 'order-amount' },
    { id: 'amount-true', source: 'order-amount', sourceHandle: 'true', target: 'transform' },
    { id: 'amount-false', source: 'order-amount', sourceHandle: 'false', target: 'delay' },
  ],
} satisfies BranchingGraph;

for (const amount of [75_000, 20_000]) {
  const fixtureInput = { data: { order: { amount } } };
  let step = startBranchPlan(graph);
  while (step.kind === 'node' || step.kind === 'condition') {
    step = step.kind === 'node' ? step.advance() : step.advance(fixtureInput);
  }
  console.log('Order amount %d', amount);
  if (step.kind === 'complete') {
    console.log(JSON.stringify(step.plan, null, 2));
  } else {
    console.error(JSON.stringify(step.error, null, 2));
    process.exitCode = 1;
  }
}
