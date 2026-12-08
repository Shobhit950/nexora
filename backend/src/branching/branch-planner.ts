import { evaluateCondition } from '../conditions/evaluate-condition';
import { branchingFailure } from './branching-error';
import type { BranchLabel, BranchPlan, BranchPlanProgress, BranchPlanStep, ConditionDecision } from './branching.types';
import { validateBranchingGraph } from './branching-validator';

type SelectedNode = { id: string; previous: SelectedNode | undefined; decision?: ConditionDecision };

function complete(previous: SelectedNode | undefined, nodeIds: Iterable<string>): BranchPlan {
  const selectedNodeIds: string[] = [];
  const decisions: ConditionDecision[] = [];
  for (let entry = previous; entry; entry = entry.previous) {
    selectedNodeIds.push(entry.id);
    if (entry.decision) decisions.push(structuredClone(entry.decision));
  }
  const selected = new Set(selectedNodeIds);
  return {
    selectedNodeIds: selectedNodeIds.reverse(),
    decisions: decisions.reverse(),
    excludedNodeIds: [...nodeIds].filter(id => !selected.has(id)).sort(),
  };
}

/** Produce one step at a time, using topology-only validation for an already parsed execution graph. */
export function startBranchPlan<T>(
  input: T, validate: (input: T) => ReturnType<typeof validateBranchingGraph> = validateBranchingGraph,
): BranchPlanStep {
  const validation = validate(input);
  if (validation.kind === 'error') return validation;
  const { graph } = validation;

  function next(nodeId: string | undefined, previous?: SelectedNode): BranchPlanProgress {
    if (nodeId === undefined) return { kind: 'complete', plan: complete(previous, graph.nodes.keys()) };
    // All edge endpoints and the trigger exist in the validated snapshot.
    const node = graph.nodes.get(nodeId)!;
    const routes = graph.outgoing.get(nodeId);
    if (node.type !== 'condition') {
      return {
        kind: 'node', nodeId, nodeType: node.type,
        advance: () => next(routes?.get(null)?.target, { id: nodeId, previous }),
      };
    }
    return {
      kind: 'condition', nodeId,
      advance(input) {
        if (input === undefined) return branchingFailure('MISSING_CONDITION_INPUT', { nodeId });
        const outcome = evaluateCondition(input, node.data);
        if ('error' in outcome) {
          return branchingFailure('CONDITION_EVALUATION_FAILED', { nodeId, conditionError: outcome.error });
        }
        const branch: BranchLabel = outcome.result ? 'true' : 'false';
        const edge = routes?.get(branch);
        const decision: ConditionDecision = {
          nodeId, result: outcome.result, branch,
          selectedEdge: edge ? { edgeId: edge.id, targetNodeId: edge.target } : null,
        };
        return { ...next(edge?.target, { id: nodeId, previous, decision }), decision: structuredClone(decision) };
      },
    };
  }

  return next(graph.triggerId);
}
