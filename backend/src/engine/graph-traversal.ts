import type { EngineWorkflowNode } from '../validators/workflow-graph.schema';

// Each node in a path from a root has at most one incoming and one outgoing edge.
export function executionPath(
  root: EngineWorkflowNode,
  successorById: ReadonlyMap<string, EngineWorkflowNode>,
): EngineWorkflowNode[] {
  const path: EngineWorkflowNode[] = [];
  for (let node: EngineWorkflowNode | undefined = root; node; node = successorById.get(node.id)) {
    path.push(node);
  }
  return path;
}
