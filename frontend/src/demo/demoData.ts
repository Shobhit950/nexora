import type { ExecutionAnalyticsData, ExecutionCounts, ExecutionDetails, ExecutionList, ExecutionPeriod, ExecutionQuery, ExecutionSource, HistoricalPayload } from '../services/executionHistoryApi';
import type { WorkflowJson, WorkflowRunReport } from '../services/workflowExecution';
import type { Workflow, WorkflowList, WorkflowQuery } from '../services/workflowApi';
import type { SlackStatus } from '../services/slackApi';
import { demoInput, demoTemplates, demoWorkflow, simulateDemo } from '../services/demoWorkflow';

export const demoAccount = { id: 'portfolio-demo', name: 'Demo Visitor', email: 'visitor@example.test' };
export const demoStorageKey = 'nexora.demo.workspace.v2';
export const demoPaths = { workflows: '/demo/workflows', executions: '/demo/executions', analytics: '/demo/analytics', integrations: '/demo/integrations', settings: '/demo/settings' };

type Payload = { input: WorkflowJson; output: WorkflowJson };
export type DemoExecution = ExecutionDetails & { demoPayload: Payload; stepPayloads: Payload[] };
export type DemoState = { workflows: Workflow[]; runs: DemoExecution[]; slack: SlackStatus };

function summary(value: WorkflowJson): HistoricalPayload {
  const type = typeof value;
  return { redacted: true, type: value === null ? 'null' : Array.isArray(value) ? 'array' :
    type === 'boolean' || type === 'number' || type === 'string' ? type : 'object' };
}
function snapshot(value: WorkflowJson): WorkflowJson {
  return JSON.stringify(value).length <= 1500 ? value : '[Large payload omitted from demo history]';
}

export function demoExecution(report: WorkflowRunReport, input: WorkflowJson, source: ExecutionSource, id: string = crypto.randomUUID()): DemoExecution {
  const { workflowId, workflowName, status, startedAt, finishedAt, durationMs, nodes, output } = report;
  const error = report.status === 'success' ? null : report.error;
  return {
    id, workflowId, workflowNameSnapshot: workflowName, status, source, startedAt, finishedAt, durationMs, createdAt: startedAt,
    errorCode: error?.code ?? null, errorMessage: error?.message ?? null,
    input: summary(input), output: status === 'success' ? summary(output) : null,
    demoPayload: { input: snapshot(input), output: snapshot(output) },
    stepPayloads: nodes.map(node => ({ input: snapshot(node.input), output: node.status === 'success' ? snapshot(node.output) : null })),
    steps: nodes.map((node, index) => ({
      id: id + ':' + index, nodeId: node.nodeId, nodeType: node.nodeType, stepOrder: index, status: node.status,
      startedAt: node.startedAt, finishedAt: node.finishedAt, durationMs: node.durationMs, input: summary(node.input),
      output: node.status === 'success' ? summary(node.output) : null,
      errorCode: node.status === 'success' ? null : node.error.code,
      errorMessage: node.status === 'success' ? null : node.error.message,
      ...(node.status === 'success' && node.conditionDecision && { conditionResult: node.conditionDecision.result }),
    })),
  };
}

export function resetDemoState(now = Date.now()): DemoState {
  const workflows = [
    { ...demoWorkflow(demoTemplates[0]), name: 'AI-powered lead automation', description: 'Sample AI draft that captures and prioritizes sales leads.' },
    { ...demoWorkflow(demoTemplates[0]), name: 'Budget-based Slack notifications' },
    ...demoTemplates.slice(2).map(demoWorkflow),
  ].map((workflow, index): Workflow => ({
    ...workflow, id: '10000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
    status: index === 0 || index === 4 ? 'draft' : 'active',
  }));
  const sample = JSON.parse(demoInput) as Record<string, WorkflowJson>;
  const runs = Array.from({ length: 27 }, (_, index) => {
    const workflow = workflows[index % workflows.length]!;
    const source = workflow.nodes[0]?.type === 'scheduleTrigger' ? 'schedule' : workflow.nodes[0]?.type === 'webhookTrigger' ? 'webhook' : 'manual';
    const input = { ...sample, email: index % 7 === 0 ? 'invalid-address' : sample.email!, budget: index % 2 ? 20_000 : 75_000 };
    const report = simulateDemo(workflow, workflow, input);
    const time = now - (index * index + 1) * 3_600_000;
    const durationMs = 90 + (index * 31) % 260;
    const startedAt = new Date(time).toISOString();
    const finishedAt = new Date(time + durationMs).toISOString();
    return demoExecution({ ...report, startedAt, finishedAt, durationMs,
      nodes: report.nodes.map(node => ({ ...node, startedAt, finishedAt, durationMs: Math.round(durationMs / report.nodes.length) })),
    }, input, source, '20000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'));
  });
  return { workflows, runs, slack: { state: 'configured', verifiedAt: null } };
}

function paginate<T>(items: T[], page = 1, limit = 10) {
  return { items: items.slice((page - 1) * limit, page * limit),
    pagination: { page, limit, total: items.length, totalPages: Math.ceil(items.length / limit) } };
}

export function demoWorkflowList(workflows: Workflow[], query: WorkflowQuery): WorkflowList {
  const search = query.search?.toLowerCase();
  return paginate(workflows.filter(workflow => (!search || workflow.name.toLowerCase().includes(search)) &&
    (!query.status || workflow.status === query.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), query.page, query.limit);
}

export function demoExecutionList(runs: DemoExecution[], query: ExecutionQuery): ExecutionList {
  return paginate(runs.filter(run => (!query.workflowId || run.workflowId === query.workflowId) &&
    (!query.status || run.status === query.status)), query.page, query.limit);
}

const blankCounts = (): ExecutionCounts => ({ total: 0, successful: 0, failed: 0, cancelled: 0 });
const periods = { '24h': 24, '7d': 7, '30d': 30, '90d': 90 };

export function demoAnalytics(runs: DemoExecution[], period: ExecutionPeriod, now = Date.now()): ExecutionAnalyticsData {
  const size = period === '24h' ? 3_600_000 : 86_400_000;
  const end = (Math.floor(now / size) + 1) * size;
  const start = end - periods[period] * size;
  const buckets = Array.from({ length: periods[period] }, (_, i) => ({
    ...blankCounts(), start: new Date(start + i * size).toISOString(),
  }));
  const counts = blankCounts();
  let totalDuration = 0;
  for (const run of runs) {
    const bucket = buckets[Math.floor((Date.parse(run.startedAt) - start) / size)];
    if (!bucket) continue;
    const name = run.status === 'success' ? 'successful' : run.status;
    bucket[name]++;
    bucket.total++;
    counts[name]++;
    counts.total++;
    totalDuration += run.durationMs;
  }
  return { period, resolution: period === '24h' ? 'hour' : 'day', timezone: 'UTC',
    from: new Date(start).toISOString(), to: new Date(end).toISOString(), buckets,
    metrics: { ...counts, successRate: counts.total ? counts.successful / counts.total : null,
      averageDurationMs: counts.total ? totalDuration / counts.total : null } };
}
