import { isDeepStrictEqual } from 'node:util';
import type { WorkflowEdge, WorkflowNode } from '../db/workflow.types';
import { validateExecutionGraph } from '../engine/graph-validator';
import { nextOccurrence } from './next-occurrence';
import { scheduleConfigSchema, type ScheduleConfig } from './schedule-config';

export type ScheduleGraph = { nodes: WorkflowNode[]; edges: WorkflowEdge[] };

export function scheduleGraphEligibility(graph: ScheduleGraph, enableHttpRequest: boolean) {
  const node = graph.nodes.find(item => item.type === 'scheduleTrigger');
  if (!node) return { state: 'unconfigured' as const, reason: 'Add a Schedule Trigger and save the workflow.' };
  const config = scheduleConfigSchema.safeParse(node.data);
  if (!config.success) return { state: 'invalid' as const, reason: 'The Schedule Trigger configuration is invalid.' };
  if (!enableHttpRequest && graph.nodes.some(item => item.type === 'httpRequest')) {
    return { state: 'invalid' as const, reason: 'HTTP Request nodes are disabled on this server.' };
  }
  const graphValidation = validateExecutionGraph(graph, enableHttpRequest, 'scheduleTrigger');
  if (!graphValidation.valid) return { state: 'invalid' as const, reason: graphValidation.issues[0]?.message ?? 'Invalid workflow graph.' };
  return { state: 'ready' as const, config: config.data };
}

export function scheduleEdit(
  previous: ScheduleGraph, current: ScheduleGraph, active: { nextRunAt: Date },
  disable: boolean, enableHttpRequest: boolean, now: Date,
) {
  const eligibility = scheduleGraphEligibility(current, enableHttpRequest);
  if (eligibility.state === 'unconfigured') return { kind: 'remove' as const };
  if (disable || eligibility.state === 'invalid') return { kind: 'disable' as const };
  if (isDeepStrictEqual(previous, current)) return { kind: 'unchanged' as const };

  const oldTrigger = previous.nodes.find(node => node.type === 'scheduleTrigger');
  const newTrigger = current.nodes.find(node => node.type === 'scheduleTrigger');
  if (oldTrigger?.id !== newTrigger?.id) return { kind: 'disable' as const };
  const recalculated = !isDeepStrictEqual(oldTrigger?.data, eligibility.config);
  return { kind: 'revise' as const, nextRunAt: recalculated ? nextOccurrence(eligibility.config, now) : active.nextRunAt };
}

export const lateWindowMs = 60_000;
export const claimLeaseMs = 60_000;

export function dueOccurrence(config: ScheduleConfig, scheduledAt: Date, now: Date) {
  return {
    claim: now.getTime() - scheduledAt.getTime() < lateWindowMs,
    nextRunAt: nextOccurrence(config, now, scheduledAt),
  };
}
