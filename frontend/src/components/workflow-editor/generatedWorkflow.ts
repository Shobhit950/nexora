import type { WorkflowJson } from '../../services/workflowExecution';
import type { WorkflowEdge, WorkflowNode } from '../../services/workflowApi';
import { workflowJsonProblem } from './executionPresentation';
import { parseEditorFieldPath } from './fieldPath';
import { executionGraphHint, graphDraft, hydrateGraph, isNodeKind, MAX_EDGES, MAX_NODES, type EditorGraph, type NodeKind } from './graph';
import { isScheduleConfig } from './scheduleDraft';

type ConfigurationNotice = { nodeId: string; field: string; message: string };
export type GeneratedWorkflow = {
  name: string;
  description?: string;
  graph: EditorGraph;
  configurationNeeded: ConfigurationNotice[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const onlyFields = (value: Record<string, unknown>, fields: string[]) => Object.keys(value).every(key => fields.includes(key));
const isPath = (value: unknown) => typeof value === 'string' && parseEditorFieldPath(value) !== undefined;

function hasConditionSettings(config: unknown): boolean {
  if (!isRecord(config)) return false;
  const { field, operator, value, conditions } = config;
  if (operator === 'AND' || operator === 'OR') {
    return Array.isArray(conditions) && conditions.length > 0 && conditions.every(hasConditionSettings);
  }
  if (!isPath(field)) return false;
  switch (operator) {
    case 'exists': case 'notExists': return !Object.hasOwn(config, 'value');
    case 'greaterThan': case 'greaterThanOrEqual': case 'lessThan': case 'lessThanOrEqual': return typeof value === 'number';
    case 'equals': case 'notEquals': return value === null || ['string', 'number', 'boolean'].includes(typeof value);
    default: return false;
  }
}

// Check the JSON shape before hydration. The editor then checks settings and topology with its normal graph validation.
function hasNodeSettings(type: NodeKind, data: Record<string, unknown>) {
  switch (type) {
    case 'manualTrigger': case 'webhookTrigger': return Object.keys(data).length === 0;
    case 'scheduleTrigger': return isScheduleConfig(data);
    case 'delay': return typeof data.durationMs === 'number';
    case 'transform': return typeof data.operation === 'string';
    case 'httpRequest': return (data.method === 'GET' || data.method === 'POST') && typeof data.url === 'string' &&
      (data.timeoutMs === undefined || typeof data.timeoutMs === 'number') &&
      (data.headers === undefined || (isRecord(data.headers) && Object.values(data.headers).every(value => typeof value === 'string')));
    case 'mapping': return Array.isArray(data.mappings) && data.mappings.length > 0 &&
      data.mappings.every(rule => isRecord(rule) && isPath(rule.source) && isPath(rule.target)) &&
      (data.output === undefined || data.output === 'merge' || data.output === 'replace') &&
      (data.onMissing === undefined || data.onMissing === 'error' || data.onMissing === 'skip');
    case 'condition': return hasConditionSettings(data);
    case 'saveLead': return [data.namePath, data.emailPath, data.budgetPath].every(isPath);
    case 'sendSlack': return typeof data.text === 'string';
    case 'sendEmail': return typeof data.subject === 'string' && typeof data.text === 'string' &&
      (data.recipientMode === 'static' ? typeof data.recipientEmail === 'string'
        : (data.recipientMode === undefined || data.recipientMode === 'dynamic') && typeof data.recipientPath === 'string');
  }
}

function isNode(value: unknown): value is WorkflowNode {
  return isRecord(value) && onlyFields(value, ['id', 'type', 'position', 'data']) && typeof value.id === 'string' &&
    typeof value.type === 'string' && isNodeKind(value.type) && isRecord(value.position) &&
    typeof value.position.x === 'number' && typeof value.position.y === 'number' &&
    isRecord(value.data) && hasNodeSettings(value.type, value.data);
}

function isEdge(value: unknown): value is WorkflowEdge {
  return isRecord(value) && onlyFields(value, ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'type']) &&
    typeof value.id === 'string' && typeof value.source === 'string' && typeof value.target === 'string' &&
    (value.sourceHandle == null || value.sourceHandle === 'true' || value.sourceHandle === 'false') && value.targetHandle == null &&
    (value.type === undefined || (typeof value.type === 'string' && ['default', 'straight', 'step', 'smoothstep'].includes(value.type)));
}

export function readGeneratedWorkflow(value: unknown): GeneratedWorkflow | undefined {
  if (!isRecord(value) || !isRecord(value.workflow) || !Array.isArray(value.configurationNeeded)) return;
  const { name, description, nodes, edges } = value.workflow;
  if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
    (description !== undefined && (typeof description !== 'string' || description.length > 2_000)) ||
    !Array.isArray(nodes) || nodes.length > MAX_NODES || !Array.isArray(edges) || edges.length > MAX_EDGES ||
    workflowJsonProblem(value as WorkflowJson) || !nodes.every(isNode) || !edges.every(isEdge)) return;

  const ids = new Set(nodes.map(node => node.id));
  const configurationNeeded = value.configurationNeeded;
  if (!configurationNeeded.every((notice): notice is ConfigurationNotice => isRecord(notice) &&
    typeof notice.nodeId === 'string' && ids.has(notice.nodeId) && typeof notice.field === 'string' &&
    Boolean(notice.field.trim()) && typeof notice.message === 'string' && Boolean(notice.message.trim()))) return;

  const graph = hydrateGraph({ nodes, edges });
  if (executionGraphHint(graphDraft(graph), [])) return;
  return { name, description, graph, configurationNeeded };
}
