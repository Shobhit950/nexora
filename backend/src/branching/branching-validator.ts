import type { WorkflowEdge } from '../db/workflow.types';
import { branchingFailure, type BranchingFailure } from './branching-error';
import { branchingGraphSchema, graphSchemaError, type BranchingGraph, type BranchingNode } from './branching.schema';
import type { BranchLabel, OutgoingEdges, ValidatedBranchingGraph } from './branching.types';

type Validation = { kind: 'valid'; graph: ValidatedBranchingGraph } | BranchingFailure;

function validateConnectivity(
  triggerId: string,
  nodes: ReadonlyMap<string, BranchingNode>,
  outgoing: ReadonlyMap<string, OutgoingEdges>,
  incoming: ReadonlyMap<string, WorkflowEdge>,
): BranchingFailure | undefined {
  const finished = new Set<string>();
  const active = new Set<string>();

  function findCycle(nodeId: string): WorkflowEdge | undefined {
    if (finished.has(nodeId)) return undefined;
    active.add(nodeId);
    for (const edge of outgoing.get(nodeId)?.values() ?? []) {
      if (active.has(edge.target)) return edge;
      const cycle = findCycle(edge.target);
      if (cycle) return cycle;
    }
    active.delete(nodeId);
    finished.add(nodeId);
  }

  const reachableCycle = findCycle(triggerId);
  if (reachableCycle) return branchingFailure('CYCLE', { nodeId: reachableCycle.target, edgeId: reachableCycle.id });
  const unreachable = [...nodes.keys()].filter(id => !finished.has(id));
  for (const nodeId of unreachable) {
    const cycle = findCycle(nodeId);
    if (cycle) return branchingFailure('CYCLE', { nodeId: cycle.target, edgeId: cycle.id });
  }

  const triggerIncoming = incoming.get(triggerId);
  if (triggerIncoming) {
    return branchingFailure('TRIGGER_HAS_PREDECESSOR', { nodeId: triggerId, edgeId: triggerIncoming.id });
  }
  const [disconnected] = unreachable;
  if (disconnected !== undefined) return branchingFailure('DISCONNECTED_NODE', { nodeId: disconnected });
}

export function validateBranchingGraph(input: unknown): Validation {
  const parsed = branchingGraphSchema.safeParse(input);
  if (!parsed.success) return graphSchemaError(input, parsed.error.issues[0]);
  return validateBranchingTopology(parsed.data);
}

/** Check a graph whose node and edge configurations have already been parsed. */
export function validateBranchingTopology(graph: BranchingGraph): Validation {
  const nodes = new Map<string, BranchingNode>();
  const triggers: string[] = [];
  for (const node of graph.nodes) {
    if (nodes.has(node.id)) return branchingFailure('DUPLICATE_NODE_ID', { nodeId: node.id });
    nodes.set(node.id, node);
    if (node.type === 'manualTrigger' || node.type === 'webhookTrigger' || node.type === 'scheduleTrigger') triggers.push(node.id);
  }
  const [triggerId, extraTrigger] = triggers;
  if (triggerId === undefined) return branchingFailure('MISSING_TRIGGER');
  if (extraTrigger !== undefined) return branchingFailure('MULTIPLE_TRIGGERS', { nodeId: extraTrigger });

  const edgeIds = new Set<string>();
  const incoming = new Map<string, WorkflowEdge>();
  const outgoing = new Map<string, Map<BranchLabel | null, WorkflowEdge>>();
  for (const edge of graph.edges) {
    const edgeId = edge.id;
    if (edgeIds.has(edgeId)) return branchingFailure('DUPLICATE_EDGE_ID', { edgeId });
    edgeIds.add(edgeId);

    const source = nodes.get(edge.source);
    if (!source) return branchingFailure('MISSING_NODE_REFERENCE', { nodeId: edge.source, edgeId });
    if (!nodes.has(edge.target)) return branchingFailure('MISSING_NODE_REFERENCE', { nodeId: edge.target, edgeId });

    const condition = source.type === 'condition';
    const handle = edge.sourceHandle;
    const branch = handle === 'true' || handle === 'false' ? handle : null;
    if (condition !== (branch !== null)) return branchingFailure('INVALID_EDGE_LABEL', { nodeId: source.id, edgeId });
    const routes = outgoing.get(source.id) ?? new Map<BranchLabel | null, WorkflowEdge>();
    if (routes.has(branch)) {
      return branchingFailure(condition ? 'DUPLICATE_BRANCH_EDGE' : 'UNSUPPORTED_FAN_OUT', { nodeId: source.id, edgeId });
    }
    if (incoming.has(edge.target)) return branchingFailure('UNSUPPORTED_MERGE', { nodeId: edge.target, edgeId });
    routes.set(branch, edge);
    outgoing.set(source.id, routes);
    incoming.set(edge.target, edge);
  }

  const issue = validateConnectivity(triggerId, nodes, outgoing, incoming);
  return issue ?? { kind: 'valid', graph: { triggerId, nodes, outgoing } };
}
