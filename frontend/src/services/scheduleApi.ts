import { api } from '../auth/api';
import type { WorkflowStatus } from './workflowApi';

export type ScheduleStatus = {
  scheduleId: string | null;
  state: 'unconfigured' | 'invalid' | 'disabled' | 'enabled';
  enabled: boolean;
  activationEnabled: boolean;
  reason: string | null;
  timezone: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  workflowStatus: WorkflowStatus;
};

const schedulePath = (id: string) => '/api/workflows/' + encodeURIComponent(id) + '/schedule';

export async function getSchedule(id: string, signal: AbortSignal) {
  const { data } = await api.get<ScheduleStatus>(schedulePath(id), { requiresAuth: true, signal });
  return data;
}

export async function setSchedule(id: string, change: { enabled: false } | { enabled: true; workflowVersion: string }) {
  const { data } = await api.put<ScheduleStatus>(schedulePath(id), change, { requiresAuth: true });
  return data;
}
