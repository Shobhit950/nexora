import { api } from '../auth/api';
import type { WorkflowNode } from './workflowApi';
import type { RunStatus } from './workflowExecution';

export type ExecutionStatus = RunStatus;
export type ExecutionSource = 'manual' | 'webhook' | 'schedule';
export const executionSourceLabel: Record<ExecutionSource, string> = { manual: 'Manual', webhook: 'Webhook', schedule: 'Scheduled' };
export type ExecutionPeriod = '24h' | '7d' | '30d' | '90d';

type ExecutionTiming = { startedAt: string; finishedAt: string; durationMs: number };
type ExecutionOutcome = ExecutionTiming & { id: string; status: ExecutionStatus; errorCode: string | null };
export type HistoricalPayload = { redacted: true; type: 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object' };
type HistoricalResult = { input: HistoricalPayload; output: HistoricalPayload | null; errorMessage: string | null };

export type ExecutionListItem = ExecutionOutcome & {
  workflowId: string | null;
  workflowNameSnapshot: string;
  source: ExecutionSource;
  createdAt: string;
};
export type ExecutionStep = ExecutionOutcome & HistoricalResult & {
  nodeId: string;
  nodeType: WorkflowNode['type'];
  conditionResult?: boolean | null;
  stepOrder: number;
};
export type ExecutionDetails = ExecutionListItem & HistoricalResult & { steps: ExecutionStep[] };
export type ExecutionList = {
  items: ExecutionListItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
};
export type ExecutionQuery = { page?: number; limit?: number; workflowId?: string; status?: ExecutionStatus };

export type ExecutionCounts = { total: number; successful: number; failed: number; cancelled: number };
export type ExecutionAnalyticsData = {
  period: ExecutionPeriod;
  resolution: 'hour' | 'day';
  timezone: 'UTC';
  from: string;
  to: string;
  metrics: ExecutionCounts & { successRate: number | null; averageDurationMs: number | null };
  buckets: (ExecutionCounts & { start: string })[];
};

const url = '/api/executions';
const authenticated = { requiresAuth: true };

export const isExecutionUuid = (value: string) =>
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(value);

export async function listExecutions(params: ExecutionQuery, signal: AbortSignal) {
  const { data } = await api.get<ExecutionList>(url, { ...authenticated, params, signal });
  return data;
}

export async function getExecution(id: string, signal: AbortSignal) {
  const { data } = await api.get<ExecutionDetails>(url + '/' + encodeURIComponent(id), { ...authenticated, signal });
  return data;
}

export async function getExecutionAnalytics(period: ExecutionPeriod, signal: AbortSignal) {
  const { data } = await api.get<ExecutionAnalyticsData>(url + '/analytics', {
    ...authenticated, params: { period }, signal,
  });
  return data;
}
