import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateCondition, type ConditionResult } from '../../conditions/evaluate-condition';
import { startBranchPlan } from '../branch-planner';
import type { BranchingErrorCode } from '../branching-error';
import type { BranchingGraph } from '../branching.schema';
import type { BranchPlan, BranchPlanStep } from '../branching.types';
import { validateBranchingGraph } from '../branching-validator';

const position = { x: 0, y: 0 };
const trigger = { id: 'start', type: 'manualTrigger', position, data: {} } as const;
const condition = {
  id: 'decision', type: 'condition', position,
  data: { field: 'data.order.amount', operator: 'greaterThan', value: 50_000 },
} as const;
const transform = { id: 'transform', type: 'transform', position, data: { operation: 'uppercase' } } as const;
const delay = { id: 'delay', type: 'delay', position, data: { durationMs: 60_000 } } as const;
const startEdge = { id: 'start-decision', source: 'start', target: 'decision' };
const trueEdge = { id: 'yes', source: 'decision', target: 'transform', sourceHandle: 'true' };
const falseEdge = { id: 'no', source: 'decision', target: 'delay', sourceHandle: 'false' };
const branching = {
  nodes: [delay, condition, transform, trigger],
  edges: [falseEdge, startEdge, trueEdge],
} satisfies BranchingGraph;

function expectError(step: BranchPlanStep, code: BranchingErrorCode) {
  assert.equal(step.kind, 'error');
  assert.equal(step.error.code, code);
  return step.error;
}

function finish(step: BranchPlanStep, inputs = new Map<string, unknown>()): BranchPlan {
  while (step.kind === 'node' || step.kind === 'condition') {
    step = step.kind === 'node' ? step.advance() : step.advance(inputs.get(step.nodeId));
  }
  assert.equal(step.kind, 'complete');
  return step.plan;
}

function atDecision(graph: unknown = branching) {
  const start = startBranchPlan(graph);
  assert.ok(start.kind === 'node' && start.nodeId === 'start');
  const next = start.advance();
  assert.ok(next.kind === 'condition' && next.nodeId === 'decision');
  return next;
}

function order(amount: number) {
  return { data: { order: { amount } } };
}

test('validates a linear graph and plans ordinary nodes without executing them', () => {
  const graph = {
    nodes: [delay, trigger, transform],
    edges: [
      { id: 'transform-delay', source: transform.id, target: delay.id, sourceHandle: null },
      { id: 'start-transform', source: trigger.id, target: transform.id, sourceHandle: 'output' },
    ],
  };
  assert.equal(validateBranchingGraph(graph).kind, 'valid');
  assert.deepEqual(finish(startBranchPlan(graph)), {
    selectedNodeIds: ['start', 'transform', 'delay'], decisions: [], excludedNodeIds: [],
  });
});

test('accepts trigger-only graphs and the offline webhook trigger shape', () => {
  const webhook = { ...trigger, type: 'webhookTrigger' };
  for (const node of [trigger, webhook]) {
    const step = startBranchPlan({ nodes: [node], edges: [] });
    assert.ok(step.kind === 'node' && step.nodeType === node.type);
    assert.deepEqual(finish(step).selectedNodeIds, ['start']);
  }
});

test('selects the true or false edge using the existing condition evaluator', () => {
  assert.equal(validateBranchingGraph(branching).kind, 'valid');
  for (const [amount, result, edge, excluded] of [
    [75_000, true, trueEdge, 'delay'],
    [20_000, false, falseEdge, 'transform'],
  ] as const) {
    const input = order(amount);
    assert.deepEqual(evaluateCondition(input, condition.data), { result });
    assert.deepEqual(finish(atDecision().advance(input)), {
      selectedNodeIds: ['start', 'decision', edge.target],
      decisions: [{
        nodeId: condition.id, result, branch: edge.sourceHandle,
        selectedEdge: { edgeId: edge.id, targetNodeId: edge.target },
      }],
      excludedNodeIds: [excluded],
    });
  }
});

test('requires explicit runtime data and distinguishes missing input from JSON null', () => {
  const step = atDecision();
  assert.equal(expectError(step.advance(), 'MISSING_CONDITION_INPUT').nodeId, 'decision');
  const graph = { ...branching, nodes: branching.nodes.map(node => node.type === 'condition'
    ? { ...node, data: { field: '$', operator: 'equals', value: null } }
    : node) };
  assert.deepEqual(finish(atDecision(graph).advance(null)).selectedNodeIds, ['start', 'decision', 'transform']);
});

test('preserves structured condition errors without exposing the supplied value', () => {
  const wrongType = { data: { order: { amount: 'private-fixture' } } };
  for (const [input, code] of [[{}, 'MISSING_FIELD'], [wrongType, 'TYPE_MISMATCH']] as const) {
    const existing: ConditionResult = evaluateCondition(input, condition.data);
    assert.ok('error' in existing && existing.error.code === code);
    const error = expectError(atDecision().advance(input), 'CONDITION_EVALUATION_FAILED');
    assert.equal(error.nodeId, 'decision');
    assert.deepEqual(error.conditionError, existing.error);
    assert.doesNotMatch(JSON.stringify(error), /private-fixture/);
  }
});

test('rejects zero triggers and multiple executable triggers', () => {
  expectError(startBranchPlan({ nodes: [delay], edges: [] }), 'MISSING_TRIGGER');
  expectError(startBranchPlan({
    nodes: [trigger, { ...trigger, id: 'hook', type: 'webhookTrigger' }], edges: [],
  }), 'MULTIPLE_TRIGGERS');
});

test('rejects duplicate node and edge identifiers', () => {
  expectError(startBranchPlan({ ...branching, nodes: [...branching.nodes, delay] }), 'DUPLICATE_NODE_ID');
  const error = expectError(startBranchPlan({
    ...branching, edges: [startEdge, trueEdge, { ...falseEdge, id: trueEdge.id }],
  }), 'DUPLICATE_EDGE_ID');
  assert.equal(error.edgeId, trueEdge.id);
});

test('rejects duplicate true and false edges separately', () => {
  for (const branch of ['true', 'false'] as const) {
    const extra = { id: 'extra', source: 'decision', target: 'extra-node', sourceHandle: branch };
    const error = expectError(startBranchPlan({
      nodes: [...branching.nodes, { ...delay, id: 'extra-node' }],
      edges: [...branching.edges, extra],
    }), 'DUPLICATE_BRANCH_EDGE');
    assert.equal(error.edgeId, extra.id);
    assert.equal(error.nodeId, 'decision');
  }
});

test('rejects missing or invalid condition labels and branch labels on ordinary nodes', () => {
  for (const sourceHandle of [null, 'other', 'FALSE', 'invalid label', true]) {
    const error = expectError(startBranchPlan({
      ...branching, edges: [startEdge, falseEdge, { ...trueEdge, sourceHandle }],
    }), 'INVALID_EDGE_LABEL');
    assert.equal(error.edgeId, trueEdge.id);
  }
  const { sourceHandle: _omitted, ...unlabeled } = trueEdge;
  expectError(startBranchPlan({ ...branching, edges: [startEdge, unlabeled, falseEdge] }), 'INVALID_EDGE_LABEL');
  expectError(startBranchPlan({
    ...branching, edges: [{ ...startEdge, sourceHandle: 'true' }, trueEdge, falseEdge],
  }), 'INVALID_EDGE_LABEL');
});

test('reports missing source and target node IDs', () => {
  for (const endpoint of ['source', 'target'] as const) {
    const error = expectError(startBranchPlan({
      ...branching, edges: [{ ...startEdge, [endpoint]: 'missing-node' }, trueEdge, falseEdge],
    }), 'MISSING_NODE_REFERENCE');
    assert.equal(error.nodeId, 'missing-node');
    assert.equal(error.edgeId, startEdge.id);
  }
});

test('detects cycles in the selected component and in disconnected components', () => {
  for (const graph of [
    { ...branching, edges: [...branching.edges, { id: 'loop', source: 'delay', target: 'start' }] },
    { nodes: [trigger, delay, transform], edges: [
      { id: 'delay-transform', source: 'delay', target: 'transform' },
      { id: 'transform-delay', source: 'transform', target: 'delay' },
    ] },
    { nodes: [trigger], edges: [{ id: 'self', source: 'start', target: 'start' }] },
  ]) {
    expectError(startBranchPlan(graph), 'CYCLE');
  }
});

test('rejects disconnected nodes and an incoming edge to the trigger', () => {
  const failure = expectError(startBranchPlan({ ...branching, edges: [startEdge, trueEdge] }), 'DISCONNECTED_NODE');
  assert.equal(failure.nodeId, 'delay');
  expectError(startBranchPlan({
    ...branching, nodes: [...branching.nodes, { ...delay, id: 'parent' }],
    edges: [...branching.edges, { id: 'predecessor', source: 'parent', target: 'start' }],
  }), 'TRIGGER_HAS_PREDECESSOR');
});

test('rejects joins, including two branches leading to the same node', () => {
  const converged = expectError(startBranchPlan({
    ...branching, edges: [startEdge, trueEdge, { ...falseEdge, target: transform.id }],
  }), 'UNSUPPORTED_MERGE');
  assert.equal(converged.nodeId, 'transform');
  expectError(startBranchPlan({
    nodes: [...branching.nodes, { ...delay, id: 'join' }],
    edges: [...branching.edges, { id: 'join-a', source: 'delay', target: 'join' }, {
      id: 'join-b', source: 'transform', target: 'join',
    }],
  }), 'UNSUPPORTED_MERGE');
});

test('rejects ordinary node fan-out even when the endpoints and handles differ', () => {
  expectError(startBranchPlan({
    ...branching, edges: [startEdge, { id: 'fan-out', source: 'start', target: 'transform', sourceHandle: 'output' }],
  }), 'UNSUPPORTED_FAN_OUT');
});

test('stops when the selected edge is absent and records the decision without an edge ID', () => {
  const graph = { nodes: [trigger, condition, transform], edges: [startEdge, trueEdge] };
  assert.deepEqual(finish(atDecision(graph).advance(order(20_000))), {
    selectedNodeIds: ['start', 'decision'],
    decisions: [{ nodeId: 'decision', result: false, branch: 'false', selectedEdge: null }],
    excludedNodeIds: ['transform'],
  });
  assert.deepEqual(finish(atDecision({ nodes: [trigger, condition], edges: [startEdge] }).advance(order(75_000))), {
    selectedNodeIds: ['start', 'decision'],
    decisions: [{ nodeId: 'decision', result: true, branch: 'true', selectedEdge: null }],
    excludedNodeIds: [],
  });
});

test('pauses at each selected decision for actual data and skips the unselected subtree', () => {
  const nested = { ...condition, id: 'after-http', data: { field: 'http.body.accepted', operator: 'equals', value: true } };
  const skipped = { ...condition, id: 'left-out', data: { field: 'unavailable.value', operator: 'equals', value: true } };
  const httpRequest = {
    id: 'request', type: 'httpRequest', position, data: { method: 'GET', url: 'https://example.test/orders' },
  };
  const graph = {
    nodes: [trigger, condition, httpRequest, nested, transform, delay, skipped, { ...delay, id: 'left-out-child' }],
    edges: [
      startEdge, { ...trueEdge, target: 'request' }, { ...falseEdge, target: 'left-out' },
      { id: 'after-request', source: 'request', target: 'after-http' },
      { id: 'accepted', source: 'after-http', target: 'transform', sourceHandle: 'true' },
      { id: 'rejected', source: 'after-http', target: 'delay', sourceHandle: 'false' },
      { id: 'skipped-true', source: 'left-out', target: 'left-out-child', sourceHandle: 'true' },
    ],
  };
  const requestStep = atDecision(graph).advance(order(75_000));
  assert.ok(requestStep.kind === 'node' && requestStep.nodeType === 'httpRequest');
  const nextDecision = requestStep.advance();
  assert.ok(nextDecision.kind === 'condition' && nextDecision.nodeId === 'after-http');
  expectError(nextDecision.advance(), 'MISSING_CONDITION_INPUT');
  const first = finish(nextDecision.advance({ http: { body: { accepted: false } } }));
  assert.deepEqual(first.selectedNodeIds, ['start', 'decision', 'request', 'after-http', 'delay']);
  assert.deepEqual(first.decisions.map(entry => entry.branch), ['true', 'false']);
  assert.deepEqual(first.excludedNodeIds, ['left-out', 'left-out-child', 'transform']);
  const second = finish(nextDecision.advance({ http: { body: { accepted: true } } }));
  assert.deepEqual(second.selectedNodeIds, ['start', 'decision', 'request', 'after-http', 'transform']);
});

test('keeps ordering deterministic when nodes, positions, or edges are reordered', () => {
  const inputs = new Map<string, unknown>([['decision', order(75_000)]]);
  const reordered = {
    nodes: [...branching.nodes].reverse().map((node, index) => ({ ...node, position: { x: index, y: 10 - index } })),
    edges: [...branching.edges].reverse(),
  };
  assert.deepEqual(finish(startBranchPlan(reordered), inputs), finish(startBranchPlan(branching), inputs));
});

test('rejects invalid conditions during validation even when execution could skip them', () => {
  const invalid = {
    ...condition, id: 'invalid', data: { field: 'data.__proto__.x', operator: 'exists' },
  };
  const error = expectError(startBranchPlan({
    nodes: [...branching.nodes, invalid],
    edges: [...branching.edges, { id: 'later', source: 'delay', target: invalid.id }],
  }), 'INVALID_CONDITION');
  assert.equal(error.nodeId, invalid.id);
  assert.equal(error.conditionError?.code, 'UNSAFE_PATH');
  assert.doesNotMatch(JSON.stringify(error), /__proto__/);
});

test('retains the existing graph node and edge limits', () => {
  const nodes = [trigger, ...Array.from({ length: 99 }, (_, index) => ({ ...delay, id: 'node-' + index }))];
  const edges = nodes.slice(1).map((node, index) => ({ id: 'edge-' + index, source: nodes[index]!.id, target: node.id }));
  assert.equal(finish(startBranchPlan({ nodes, edges })).selectedNodeIds.length, 100);
  expectError(startBranchPlan({ nodes: [...nodes, { ...delay, id: 'extra-node' }], edges }), 'GRAPH_LIMIT');
  expectError(startBranchPlan({
    nodes, edges: Array.from({ length: 201 }, (_, index) => ({ ...startEdge, id: 'edge-' + index })),
  }), 'GRAPH_LIMIT');
});

test('rejects unsafe graph objects without invoking getters or proxy traps', () => {
  const getter = Object.defineProperty({}, 'nodes', { enumerable: true, get() { assert.fail('unexpected getter'); } });
  const proxy = new Proxy(branching, { ownKeys() { assert.fail('unexpected trap'); } });
  const unsafe = JSON.parse('{"nodes":[],"edges":[],"__proto__":{"injected":true}}');
  for (const graph of [getter, proxy, unsafe]) expectError(startBranchPlan(graph), 'INVALID_GRAPH');
  expectError(startBranchPlan({ nodes: [{ ...trigger, type: 'unknown' }], edges: [] }), 'UNSUPPORTED_NODE_TYPE');
});

test('leaves graph and data intact and holds a snapshot across planner steps', () => {
  const graph = structuredClone(branching);
  const input = Object.freeze({ data: Object.freeze({ order: Object.freeze({ amount: 75_000 }) }) });
  const frozenGraph = Object.freeze({
    nodes: Object.freeze(graph.nodes.map(node => Object.freeze({ ...node, data: Object.freeze(structuredClone(node.data)) }))),
    edges: Object.freeze(graph.edges.map(edge => Object.freeze({ ...edge }))),
  });
  const source = structuredClone(frozenGraph);
  const plan = finish(atDecision(frozenGraph).advance(input));
  assert.deepEqual(frozenGraph, source);
  assert.deepEqual(input, order(75_000));

  const step = atDecision(graph);
  const storedCondition = graph.nodes.find(node => node.type === 'condition');
  assert.ok(storedCondition?.type === 'condition');
  Object.assign(storedCondition.data, { value: 100_000 });
  const snapshot = finish(step.advance(input));
  assert.deepEqual(snapshot, plan);

  const ready = step.advance(input);
  const first = finish(ready);
  first.selectedNodeIds.push('later');
  const decision = first.decisions[0];
  if (decision?.selectedEdge) decision.selectedEdge.targetNodeId = 'later';
  assert.deepEqual(finish(ready), plan);
});
