import { z } from 'zod';
import { conditionConfigError, conditionConfigSchema } from '../conditions/condition.schema';
import { validateMappingJson } from '../mapping/mapping-json';
import {
  executableWorkflowNodesSchema, webhookTriggerNodeSchema, workflowEdgesSchema,
} from '../validators/workflow-graph.schema';
import { branchingFailure, type BranchingFailure } from './branching-error';

const maxGraphBytes = 2 * 1024 * 1024;
const nodeIdentity = webhookTriggerNodeSchema.pick({ id: true, position: true });

export const conditionNodeSchema = nodeIdentity.extend({
  type: z.literal('condition'),
  data: conditionConfigSchema,
});

const branchingNodeSchema = z.discriminatedUnion('type', [
  ...executableWorkflowNodesSchema.element.options,
  webhookTriggerNodeSchema,
  conditionNodeSchema,
]);

export const branchingGraphSchema = z.unknown().superRefine((graph, ctx) => {
  const problem = validateMappingJson(graph, maxGraphBytes);
  if (!problem) return;
  const code = problem === 'invalid' ? 'INVALID_GRAPH' : 'GRAPH_LIMIT';
  ctx.addIssue({ code: 'custom', message: branchingFailure(code).error.message, params: { graphCode: code } });
}).pipe(z.strictObject({
  nodes: z.array(branchingNodeSchema).max(100),
  edges: workflowEdgesSchema,
}));

export type BranchingNode = z.infer<typeof branchingNodeSchema>;
export type BranchingGraph = z.infer<typeof branchingGraphSchema>;

function ownField(value: unknown, key: PropertyKey): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

/** Schema violations have bounded locations and sanitized messages. */
export function graphSchemaError(graph: unknown, issue: z.core.$ZodIssue | undefined): BranchingFailure {
  if ((issue?.code === 'custom' && issue.params?.graphCode === 'GRAPH_LIMIT') ||
      (issue?.code === 'too_big' && issue.path.length === 1)) {
    return branchingFailure('GRAPH_LIMIT');
  }

  const [section, index, field] = issue?.path ?? [];
  // Indexed issues only occur after the descriptor-safe JSON preflight.
  if (typeof index !== 'number' || (section !== 'nodes' && section !== 'edges')) {
    return branchingFailure('INVALID_GRAPH');
  }
  const item = ownField(ownField(graph, section), index);
  const id = nodeIdentity.shape.id.safeParse(ownField(item, 'id'));
  const location = id.success ? (section === 'nodes' ? { nodeId: id.data } : { edgeId: id.data }) : {};
  if (section === 'edges' && field === 'sourceHandle') return branchingFailure('INVALID_EDGE_LABEL', location);
  if (section === 'nodes' && field === 'type') return branchingFailure('UNSUPPORTED_NODE_TYPE', location);
  if (section === 'nodes' && field === 'data' && ownField(item, 'type') === 'condition' && issue) {
    return branchingFailure('INVALID_CONDITION', {
      ...location, conditionError: conditionConfigError({ ...issue, path: issue.path.slice(3) }),
    });
  }
  return branchingFailure('INVALID_GRAPH', location);
}
