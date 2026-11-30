import type { ExecutableWorkflowNode } from '../validators/workflow-graph.schema';

// Each node in a path from a root has at most one incoming and one outgoing edge.
export function executionPath(
  root: ExecutableWorkflowNode,
  successorById: ReadonlyMap<string, ExecutableWorkflowNode>,
): ExecutableWorkflowNode[] {
  const path: ExecutableWorkflowNode[] = [];
  for (let node: ExecutableWorkflowNode | undefined = root; node; node = successorById.get(node.id)) {
    path.push(node);
  }
  return path;
}
