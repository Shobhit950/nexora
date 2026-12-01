import type { ConditionError } from '../conditions/condition-error';

const messages = {
  INVALID_GRAPH: 'The graph contains invalid node or edge data.',
  GRAPH_LIMIT: 'The graph exceeds the branching planner size or depth limits.',
  MISSING_TRIGGER: 'The graph must have one executable trigger.',
  MULTIPLE_TRIGGERS: 'The graph contains more than one executable trigger.',
  DUPLICATE_NODE_ID: 'Node IDs must be unique.',
  DUPLICATE_EDGE_ID: 'Edge IDs must be unique.',
  MISSING_NODE_REFERENCE: 'An edge refers to a node that does not exist.',
  INVALID_EDGE_LABEL: 'Condition edges require true or false source handles. These handles are reserved for conditions.',
  DUPLICATE_BRANCH_EDGE: 'A Condition node can have at most one edge for each branch label.',
  UNSUPPORTED_FAN_OUT: 'An ordinary node can have at most one outgoing edge.',
  UNSUPPORTED_MERGE: 'A node can have at most one incoming edge.',
  CYCLE: 'The graph contains a cycle.',
  DISCONNECTED_NODE: 'Every node must be reachable from the trigger.',
  TRIGGER_HAS_PREDECESSOR: 'A trigger cannot have an incoming edge.',
  UNSUPPORTED_NODE_TYPE: 'The node type is unsupported by the branching planner.',
  INVALID_CONDITION: 'The Condition node has an invalid definition.',
  MISSING_CONDITION_INPUT: 'Supply the current workflow data to evaluate this condition.',
  CONDITION_EVALUATION_FAILED: 'The Condition node could not evaluate the supplied data.',
} as const;

export type BranchingErrorCode = keyof typeof messages;
export type BranchingError = {
  code: BranchingErrorCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
  conditionError?: ConditionError;
};
export type BranchingFailure = { kind: 'error'; error: BranchingError };

export function branchingFailure(
  code: BranchingErrorCode,
  context: Omit<BranchingError, 'code' | 'message'> = {},
): BranchingFailure {
  return { kind: 'error', error: { code, message: messages[code], ...context } };
}
