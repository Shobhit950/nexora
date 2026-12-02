import { z } from 'zod';
import { startBranchPlan } from '../branching/branch-planner';
import type { BranchingErrorCode } from '../branching/branching-error';
import { validateBranchingTopology } from '../branching/branching-validator';
import type { BranchPlanStep } from '../branching/branching.types';
import {
  executableWorkflowNodesSchema, webhookWorkflowNodesSchema, workflowEdgesSchema, workflowNodesSchema,
  type EngineWorkflowNode,
} from '../validators/workflow-graph.schema';
import type { ExecutionTrigger, GraphIssue } from './execution.types';

const graphSchema = z.object({ nodes: workflowNodesSchema, edges: workflowEdgesSchema });
const httpGraphSchema = graphSchema.extend({ nodes: executableWorkflowNodesSchema });
const webhookGraphSchema = graphSchema.extend({ nodes: webhookWorkflowNodesSchema });

type GraphValidation =
  | { valid: true; firstStep: Extract<BranchPlanStep, { kind: 'node' }>; nodeById: ReadonlyMap<string, EngineWorkflowNode> }
  | { valid: false; issues: GraphIssue[] };

const topologyIssueCodes: Partial<Record<BranchingErrorCode, GraphIssue['code']>> = {
  MISSING_TRIGGER: 'TRIGGER_COUNT',
  MULTIPLE_TRIGGERS: 'TRIGGER_COUNT',
  DUPLICATE_NODE_ID: 'DUPLICATE_NODE_ID',
  DUPLICATE_EDGE_ID: 'DUPLICATE_EDGE_ID',
  MISSING_NODE_REFERENCE: 'UNKNOWN_NODE',
  INVALID_EDGE_LABEL: 'INVALID_EDGE_HANDLE',
  DUPLICATE_BRANCH_EDGE: 'BRANCHING',
  UNSUPPORTED_FAN_OUT: 'BRANCHING',
  UNSUPPORTED_MERGE: 'MERGING',
  CYCLE: 'CYCLE',
  DISCONNECTED_NODE: 'DISCONNECTED',
  TRIGGER_HAS_PREDECESSOR: 'TRIGGER_HAS_PREDECESSOR',
};

function invalid(issue: GraphIssue): GraphValidation {
  return { valid: false, issues: [issue] };
}

export function validateExecutionGraph(
  graph: unknown, enableHttpRequest = false, triggerType: ExecutionTrigger = 'manualTrigger',
): GraphValidation {
  const schema = triggerType === 'webhookTrigger' ? webhookGraphSchema : enableHttpRequest ? httpGraphSchema : graphSchema;
  let parsed;
  try {
    parsed = schema.safeParse(graph);
  } catch {
    return invalid({ code: 'INVALID_CONFIGURATION', message: 'Workflow graph must contain readable node and edge data.' });
  }
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map(issue => ({
        code: 'INVALID_CONFIGURATION',
        message: issue.code === 'unrecognized_keys' ? 'Unexpected configuration fields.'
          : issue.code === 'invalid_union' ? 'Unsupported node type.' : issue.message,
        path: issue.path.map(String),
      })),
    };
  }

  const firstStep = startBranchPlan(parsed.data, validateBranchingTopology);
  if (firstStep.kind === 'error') {
    const { code, message, nodeId, edgeId } = firstStep.error;
    return invalid({
      code: topologyIssueCodes[code] ?? 'INVALID_CONFIGURATION', message,
      ...(nodeId !== undefined && { nodeId }), ...(edgeId !== undefined && { edgeId }),
    });
  }
  const triggerName = triggerType === 'manualTrigger' ? 'manual' : 'webhook';
  if (firstStep.kind !== 'node' || firstStep.nodeType !== triggerType) {
    return invalid({ code: 'TRIGGER_COUNT', message: `Exactly one ${triggerName} trigger is required.` });
  }
  return { valid: true, firstStep, nodeById: new Map(parsed.data.nodes.map(node => [node.id, node])) };
}
