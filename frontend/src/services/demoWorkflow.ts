import { graphDraft, hydrateGraph, prepareGraph, type EditorGraph, type NodeKind } from '../components/workflow-editor/graph';
import { layoutGeneratedGraph } from '../components/workflow-editor/generatedLayout';
import type { ConditionDefinition, Workflow, WorkflowNode } from './workflowApi';
import type { RunNodeResult, WorkflowJson, WorkflowRunReport } from './workflowExecution';

type SavedGraph = Pick<Workflow, 'nodes' | 'edges'>;
export const demoKinds = ['manualTrigger', 'saveLead', 'condition', 'sendSlack', 'delay', 'transform', 'scheduleTrigger', 'webhookTrigger', 'sendEmail'] as const satisfies readonly NodeKind[];
export const demoInput = JSON.stringify({ name: 'Jordan Lee', email: 'jordan@example.test', budget: 75000, text: 'hello nexora' }, null, 2);
const position = { x: 0, y: 0 };

const leadGraph: SavedGraph = {
  nodes: [
    { id: 'start', type: 'manualTrigger', position, data: {} as Record<string, never> },
    { id: 'lead', type: 'saveLead', position, data: { namePath: 'name', emailPath: 'email', budgetPath: 'budget' } },
    { id: 'check', type: 'condition', position, data: { field: 'budget', operator: 'greaterThan', value: 50000 } },
    { id: 'notify', type: 'sendSlack', position, data: { text: 'New priority lead: {{name}} has a budget of {{budget}}.' } },
    { id: 'wait', type: 'delay', position, data: { durationMs: 10 } },
  ],
  edges: [
    { id: 'start-lead', source: 'start', target: 'lead' },
    { id: 'lead-check', source: 'lead', target: 'check' },
    { id: 'high-budget', source: 'check', sourceHandle: 'true', target: 'notify' },
    { id: 'other-budget', source: 'check', sourceHandle: 'false', target: 'wait' },
  ],
};
const textGraph: SavedGraph = {
  nodes: [
    { id: 'start', type: 'manualTrigger', position, data: {} as Record<string, never> },
    { id: 'format', type: 'transform', position, data: { operation: 'uppercase' } },
  ],
  edges: [{ id: 'start-format', source: 'start', target: 'format' }],
};

export const demoTemplates = [
  { id: 'lead-routing', name: 'Lead qualification', description: 'Capture a lead and route budgets above 50,000 to Slack.', graph: leadGraph },
  { id: 'text-formatting', name: 'Text formatting', description: 'Convert a sample message to uppercase.', graph: textGraph },
  { id: 'daily-report', name: 'Scheduled daily reports', description: 'Preview a daily report notification at 09:00 UTC.', graph: {
    nodes: [{ id: 'start', type: 'scheduleTrigger', position, data: { mode: 'daily', time: '09:00', timezone: 'UTC' } },
      { id: 'report', type: 'sendSlack', position, data: { text: 'Daily pipeline report: {{text}}' } }],
    edges: [{ id: 'start-report', source: 'start', target: 'report' }],
  } satisfies SavedGraph },
  { id: 'contact-form', name: 'Contact form processing', description: 'Simulate a form event and capture its lead details.', graph: {
    nodes: [{ id: 'start', type: 'webhookTrigger', position, data: {} as Record<string, never> }, leadGraph.nodes[1]!],
    edges: [{ id: 'start-lead', source: 'start', target: 'lead' }],
  } satisfies SavedGraph },
  { id: 'onboarding', name: 'Customer onboarding', description: 'Preview a welcome email for a new customer.', graph: {
    nodes: [{ id: 'start', type: 'manualTrigger', position, data: {} as Record<string, never> },
      { id: 'welcome', type: 'sendEmail', position, data: { recipientPath: 'email', subject: 'Welcome, {{name}}', text: 'Your Nexora workspace is ready.' } }],
    edges: [{ id: 'start-welcome', source: 'start', target: 'welcome' }],
  } satisfies SavedGraph },
] as const;
export type DemoTemplate = typeof demoTemplates[number];

export function demoWorkflow(template: DemoTemplate): Workflow {
  const seed = graphDraft(layoutGeneratedGraph(hydrateGraph(template.graph)));
  const prepared = prepareGraph(seed);
  const graph = 'graph' in prepared ? prepared.graph : template.graph;
  const timestamp = new Date().toISOString();
  return { ...graph, id: template.id, userId: 'portfolio-demo', name: template.name, description: template.description,
    status: 'draft', createdAt: timestamp, updatedAt: timestamp };
}

export function templateGraph(template: DemoTemplate): EditorGraph {
  return hydrateGraph(template.graph);
}

function field(input: WorkflowJson, path: string): WorkflowJson | undefined {
  let value: WorkflowJson | undefined = input;
  if (path === '$') return value;
  for (const part of path.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, WorkflowJson>)[part];
  }
  return value;
}

function decision(input: WorkflowJson, node: ConditionDefinition): boolean {
  if ('conditions' in node) {
    const results = node.conditions.map(child => decision(input, child));
    return node.operator === 'AND' ? results.every(Boolean) : results.some(Boolean);
  }
  const value = field(input, node.field);
  switch (node.operator) {
    case 'exists': return value !== undefined;
    case 'notExists': return value === undefined;
    case 'equals': case 'notEquals':
      if (value === undefined || (node.value === null ? value !== null : typeof value !== typeof node.value)) {
        throw new Error('The condition needs a field of the configured type.');
      }
      return node.operator === 'equals' ? value === node.value : value !== node.value;
    default:
      if (typeof value !== 'number') throw new Error('The condition needs a numeric field.');
      switch (node.operator) {
        case 'greaterThan': return value > node.value;
        case 'greaterThanOrEqual': return value >= node.value;
        case 'lessThan': return value < node.value;
        case 'lessThanOrEqual': return value <= node.value;
      }
  }
}

function renderTemplate(text: string, input: WorkflowJson) {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, path: string) => {
    const value = field(input, path);
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error('Supply scalar values for the message placeholders.');
    return String(value);
  }).slice(0, 3000);
}

function simulateStep(node: WorkflowNode, input: WorkflowJson): WorkflowJson {
  switch (node.type) {
    case 'manualTrigger': case 'scheduleTrigger': case 'webhookTrigger': case 'condition': case 'delay': return input;
    case 'saveLead': {
      const name = field(input, node.data.namePath);
      const email = field(input, node.data.emailPath);
      const budget = field(input, node.data.budgetPath);
      if (typeof name !== 'string' || !name.trim() || name.length > 120 || typeof email !== 'string' ||
          email.length > 254 || !/^\S+@[^@\s]+\.\S+$/.test(email) || typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0) {
        throw new Error('Supply a name, email address, and non-negative numeric budget.');
      }
      return { ...(input as Record<string, WorkflowJson>), saveLead: { status: 'simulated', budget } };
    }
    case 'sendSlack':
      return { ...(input && typeof input === 'object' && !Array.isArray(input) ? input : { input }),
        simulated: true, slackPreview: renderTemplate(node.data.text, input) };
    case 'sendEmail': {
      const recipient = node.data.recipientMode === 'static' ? node.data.recipientEmail : field(input, node.data.recipientPath);
      if (typeof recipient !== 'string' || !/^\S+@[^@\s]+\.\S+$/.test(recipient)) throw new Error('Supply a valid sample recipient address.');
      return { ...(input && typeof input === 'object' && !Array.isArray(input) ? input : { input }), simulated: true, emailPreview: {
        recipient, subject: renderTemplate(node.data.subject, input), text: renderTemplate(node.data.text, input),
      } };
    }
    case 'transform': {
      const text = field(input, 'text');
      if (typeof text !== 'string') throw new Error('Supply a string in the text field.');
      const result = node.data.operation === 'trim' ? text.trim() : node.data.operation === 'uppercase' ? text.toUpperCase() : text.toLowerCase();
      return { ...(input as Record<string, WorkflowJson>), text: result };
    }
    default: throw new Error('This node is unavailable in the browser simulation.');
  }
}

export function simulateDemo(workflow: Pick<Workflow, 'id' | 'name'>, graph: SavedGraph, input: WorkflowJson): WorkflowRunReport {
  const startedAt = new Date().toISOString();
  const clock = () => ({ startedAt, finishedAt: new Date().toISOString(), durationMs: 0 });
  const nodes: RunNodeResult[] = [];
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  let nextId = graph.nodes.find(node => ['manualTrigger', 'scheduleTrigger', 'webhookTrigger'].includes(node.type))?.id;
  const visited = new Set<string>();
  const base = { workflowId: workflow.id, workflowName: workflow.name, nodes };
  const fail = (message: string) => ({ ...base, ...clock(), status: 'failed' as const, output: null, error: { code: 'DEMO_SIMULATION', message } });
  if (!nextId) return fail('Add a trigger to run this simulation.');
  while (nextId) {
    const current: WorkflowNode | undefined = byId.get(nextId);
    if (!current) return fail('A connection points to a missing node.');
    if (visited.has(current.id)) return fail('Remove the loop before running the simulation.');
    visited.add(current.id);
    const step = { nodeId: current.id, nodeType: current.type, input, ...clock() };
    try {
      const result = current.type === 'condition' ? decision(input, current.data) : undefined;
      const branch = result === undefined ? undefined : result ? 'true' as const : 'false' as const;
      const nodeId = current.id;
      const edge = graph.edges.find(edge => edge.source === nodeId && (!branch || edge.sourceHandle === branch));
      const output = simulateStep(current, input);
      nodes.push({ ...step, status: 'success', output, ...(result !== undefined && branch && { conditionDecision: {
        nodeId: current.id, result, branch, selectedEdge: edge ? { edgeId: edge.id, targetNodeId: edge.target } : null,
      } }) });
      input = output;
      nextId = edge?.target;
    } catch (error) {
      const failed = fail(error instanceof Error ? error.message : 'The simulation could not complete.');
      nodes.push({ ...step, status: 'failed', error: failed.error });
      return failed;
    }
  }
  return { ...base, ...clock(), status: 'success', output: input };
}
