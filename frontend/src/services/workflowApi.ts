import { api } from '../auth/api';

import type { WorkflowJson } from './workflowExecution';

export type WorkflowStatus = 'draft' | 'active' | 'inactive';

export type WorkflowSummary = {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  status: WorkflowStatus;
  createdAt: string;
  updatedAt: string;
};

export const httpHeaderNames = ['accept', 'accept-language', 'content-language'] as const;
export type HttpHeaderName = typeof httpHeaderNames[number];
export type HttpRequestConfig = {
  method: 'GET' | 'POST';
  url: string;
  headers?: Partial<Record<HttpHeaderName, string>>;
  requestBody?: WorkflowJson;
  timeoutMs?: number;
};

export type MappingConfig = {
  mappings: { source: string; target: string }[];
  output?: 'merge' | 'replace';
  onMissing?: 'error' | 'skip';
};

export type SendEmailConfig = { subject: string; text: string } & (
  | { recipientMode?: 'dynamic'; recipientPath: string }
  | { recipientMode: 'static'; recipientEmail: string }
);

export type ScheduleConfig =
  | { mode: 'interval'; every: number; unit: 'minutes' | 'hours' }
  | { mode: 'daily'; time: string; timezone: string }
  | { mode: 'weekly'; time: string; timezone: string;
      weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday' };

export type ConditionDefinition =
  | { field: string; operator: 'exists' | 'notExists' }
  | { field: string; operator: 'equals' | 'notEquals'; value: string | number | boolean | null }
  | { field: string; operator: 'greaterThan' | 'greaterThanOrEqual' | 'lessThan' | 'lessThanOrEqual'; value: number }
  | { operator: 'AND' | 'OR'; conditions: ConditionDefinition[] };

type WorkflowNodeSettings =
  | { type: 'manualTrigger'; data: Record<string, never> }
  | { type: 'webhookTrigger'; data: Record<string, never> }
  | { type: 'scheduleTrigger'; data: ScheduleConfig }
  | { type: 'transform'; data: { operation: 'trim' | 'uppercase' | 'lowercase' } }
  | { type: 'delay'; data: { durationMs: number } }
  | { type: 'httpRequest'; data: HttpRequestConfig }
  | { type: 'mapping'; data: MappingConfig }
  | { type: 'saveLead'; data: { namePath: string; emailPath: string; budgetPath: string } }
  | { type: 'sendEmail'; data: SendEmailConfig }
  | { type: 'sendSlack'; data: { text: string } }
  | { type: 'condition'; data: ConditionDefinition };

export type WorkflowNode = WorkflowNodeSettings & {
  id: string;
  position: { x: number; y: number };
};

export type WorkflowEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  type?: 'default' | 'straight' | 'step' | 'smoothstep';
};

export type Workflow = WorkflowSummary & { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
export type CreateWorkflowInput = { name: string; description?: string };
export type UpdateWorkflowInput = {
  name?: string;
  description?: string | null;
  nodes?: WorkflowNode[];
  edges?: WorkflowEdge[];
  disableSchedule?: true;
};
export type WorkflowQuery = { page?: number; limit?: number; search?: string; status?: WorkflowStatus };
export type WorkflowList = {
  items: WorkflowSummary[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
};

const url = '/api/workflows';
const authenticated = { requiresAuth: true };

export async function listWorkflows(params: WorkflowQuery = {}, signal?: AbortSignal) {
  const { data } = await api.get<WorkflowList>(url, { ...authenticated, params, signal });
  return data;
}

export async function getWorkflow(id: string, signal?: AbortSignal) {
  const { data } = await api.get<Workflow>(url + '/' + encodeURIComponent(id), { ...authenticated, signal });
  return data;
}

export async function createWorkflow(input: CreateWorkflowInput) {
  const { data } = await api.post<Workflow>(url, input, authenticated);
  return data;
}

export async function updateWorkflow(id: string, input: UpdateWorkflowInput) {
  const { data } = await api.patch<Workflow>(url + '/' + encodeURIComponent(id), input, authenticated);
  return data;
}

export async function deleteWorkflow(id: string) {
  await api.delete(url + '/' + encodeURIComponent(id), authenticated);
}
