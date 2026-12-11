import { performance } from 'node:perf_hooks';
import type { BranchPlanProgress, BranchPlanStep, ConditionDecision } from '../branching/branching.types';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { mapFields } from '../mapping/map-fields';
import type { EngineWorkflowNode } from '../validators/workflow-graph.schema';
import { VerifiedWebhookEvent } from '../webhooks/webhook-event';
import type { ExecutionError, ExecutionOptions, ExecutionResult, ExecutionTrigger, NodeExecutionResult, WorkflowActions } from './execution.types';
import { executeDelay } from './executors/delay.executor';
import { executeHttpRequest } from './executors/http-request.executor';
import { executeManualTrigger } from './executors/manual-trigger.executor';
import { executeSaveLead, SaveLeadError } from './executors/save-lead.executor';
import { executeSendEmail, SendEmailError } from './executors/send-email.executor';
import { executeSendSlack, SlackDeliveryError } from './executors/send-slack.executor';
import { executeTransform, InvalidTransformInputError } from './executors/transform.executor';
import { validateExecutionGraph } from './graph-validator';
import { HttpRequestError } from './http/http-request.error';

const timeoutReason = Symbol('execution timeout');
const maxTimeoutMs = 2_147_483_647;

type ActiveStep = Extract<BranchPlanStep, { kind: 'node' | 'condition' }>;
type NodeRun =
  | { result: Extract<NodeExecutionResult, { status: 'success' }>; next: BranchPlanProgress }
  | { result: Exclude<NodeExecutionResult, { status: 'success' }>; next?: never };

class MappingExecutionError extends Error {}

function startTiming(started = performance.now()) {
  const startedAt = new Date().toISOString();
  return () => ({
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: performance.now() - started,
  });
}

function isJsonValue(value: unknown, ancestors: Set<object>): value is WorkflowJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  const isArray = Array.isArray(value);
  if (!isArray && Object.getPrototypeOf(value) !== Object.prototype) return false;

  ancestors.add(value);
  for (const entry of isArray ? value : Object.values(value)) {
    if (!isJsonValue(entry, ancestors)) return false;
  }
  ancestors.delete(value);
  return true;
}

function parseInput(input: unknown): WorkflowJsonValue | undefined {
  try {
    const snapshot: unknown = structuredClone(input);
    return isJsonValue(snapshot, new Set()) ? snapshot : undefined;
  } catch {
    // Uncloneable values or excessive nesting are invalid input.
    return undefined;
  }
}

function executeNode(node: EngineWorkflowNode, input: WorkflowJsonValue, signal: AbortSignal, deadline: number | undefined, actions: WorkflowActions) {
  switch (node.type) {
    case 'manualTrigger':
      return executeManualTrigger(input);
    case 'webhookTrigger':
    case 'scheduleTrigger':
      return input;
    case 'transform':
      return executeTransform(input, node.data.operation);
    case 'delay':
      return executeDelay(input, node.data.durationMs, signal);
    case 'httpRequest':
      return executeHttpRequest(input, node.data, signal, deadline);
    case 'saveLead':
      return executeSaveLead(input, node.data, actions.writeLead, signal, deadline);
    case 'sendEmail':
      return executeSendEmail(input, node.data, node.id, actions.sendEmail, signal, deadline);
    case 'sendSlack':
      return executeSendSlack(input, node.data.text, actions.sendSlack, signal);
    case 'mapping': {
      const mapped = mapFields(input, node.data);
      if (!mapped.ok) throw new MappingExecutionError(mapped.error.message);
      return mapped.output;
    }
    case 'condition':
      throw new Error('Condition nodes must be evaluated by the branch planner.');
  }
}

async function runNode(
  step: ActiveStep,
  node: EngineWorkflowNode,
  input: WorkflowJsonValue,
  signal: AbortSignal,
  deadline: number | undefined,
  cancellationError: () => ExecutionError | undefined,
  actions: WorkflowActions,
): Promise<NodeRun> {
  const finish = startTiming();
  const details = {
    nodeId: node.id, nodeType: node.type, input,
    ...(node.type === 'httpRequest' && { httpRequest: { method: node.data.method, url: node.data.url } }),
  };
  const failure = (status: 'failed' | 'cancelled', error: ExecutionError): NodeRun => ({
    result: { ...details, status, error, ...finish() },
  });
  try {
    let output = input;
    let next: BranchPlanStep;
    let conditionDecision: ConditionDecision | undefined;
    if (step.kind === 'condition') {
      const evaluated = step.advance(input);
      if (evaluated.kind !== 'error') conditionDecision = evaluated.decision;
      next = evaluated;
    } else {
      output = await executeNode(node, input, signal, deadline, actions);
      next = step.advance();
    }
    const error = cancellationError();
    if (error) return failure('cancelled', error);
    if (next.kind === 'error') return failure('failed', { code: 'NODE_EXECUTION_FAILED', message: next.error.message });
    return {
      result: { ...details, status: 'success', output, ...finish(), ...(conditionDecision && { conditionDecision }) },
      next,
    };
  } catch (cause) {
    const cancelled = cancellationError();
    const error: ExecutionError = cancelled ?? (cause instanceof InvalidTransformInputError
      ? { code: 'INVALID_TRANSFORM_INPUT', message: cause.message }
      : { code: 'NODE_EXECUTION_FAILED', message: cause instanceof HttpRequestError || cause instanceof MappingExecutionError ||
          cause instanceof SaveLeadError || cause instanceof SendEmailError || cause instanceof SlackDeliveryError
        ? cause.message : 'The node could not complete execution.' });
    return failure(cancelled ? 'cancelled' : 'failed', error);
  }
}

/** Run a saved graph or in-memory fixture. The optional input defaults to JSON null. */
export function executeWorkflow(graph: unknown, initialInput: unknown = null, options: ExecutionOptions = {}): Promise<ExecutionResult> {
  return executeGraph(graph, initialInput, options, 'manualTrigger');
}

export type ScheduleExecutionInput = {
  triggerType: 'schedule';
  scheduleId: string;
  occurrenceId: string;
  scheduledAt: string;
  startedAt: string;
  timezone: string;
};

export function executeScheduledWorkflow(graph: unknown, input: ScheduleExecutionInput, options: ExecutionOptions) {
  return executeGraph(graph, input, options, 'scheduleTrigger');
}

/** Run an event accepted by the webhook verification and delivery store. */
export async function executeWebhookWorkflow(
  graph: unknown, event: VerifiedWebhookEvent, signal?: AbortSignal,
  writeLead?: WorkflowActions['writeLead'], sendEmail?: WorkflowActions['sendEmail'],
  sendSlack?: WorkflowActions['sendSlack'],
): Promise<ExecutionResult> {
  const options = { timeoutMs: 5_000, ...(signal && { signal }), ...(writeLead && { writeLead }), ...(sendEmail && { sendEmail }),
    ...(sendSlack && { sendSlack }) };
  return executeGraph(graph, VerifiedWebhookEvent.executionInput(event), options, 'webhookTrigger');
}

async function executeGraph(
  graph: unknown,
  initialInput: unknown,
  { signal: externalSignal, timeoutMs, enableHttpRequest, ...actions }: ExecutionOptions,
  triggerType: ExecutionTrigger,
): Promise<ExecutionResult> {
  const started = performance.now();
  const finish = startTiming(started);
  const nodes: NodeExecutionResult[] = [];
  const stop = (status: 'failed' | 'cancelled', error: ExecutionError): ExecutionResult => ({
    status, error, output: null, nodes, ...finish(),
  });

  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs)) {
    return stop('failed', { code: 'INVALID_TIMEOUT', message: 'Timeout must be a whole number from 1 to 2147483647 ms.' });
  }

  const timeout = new AbortController();
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeout.signal]) : timeout.signal;
  const deadline = timeoutMs === undefined ? undefined : started + timeoutMs;
  const timer = timeoutMs !== undefined && !signal.aborted
    ? setTimeout(() => timeout.abort(timeoutReason), timeoutMs)
    : undefined;

  function cancellationError(): ExecutionError | undefined {
    // A synchronous executor may reach the deadline before the timer callback runs.
    if (!signal.aborted && deadline !== undefined && performance.now() >= deadline) timeout.abort(timeoutReason);
    if (!signal.aborted) return undefined;
    return signal.reason === timeoutReason
      ? { code: 'TIMEOUT', message: 'Workflow execution exceeded its timeout.' }
      : { code: 'ABORTED', message: 'Workflow execution was cancelled.' };
  }

  try {
    const beforeValidation = cancellationError();
    if (beforeValidation) return stop('cancelled', beforeValidation);

    const validation = validateExecutionGraph(graph, enableHttpRequest, triggerType);
    if (!validation.valid) {
      return stop('failed', { code: 'INVALID_GRAPH', message: 'Workflow graph is invalid.', issues: validation.issues });
    }

    let input = parseInput(initialInput);
    if (input === undefined) {
      return stop('failed', { code: 'INVALID_INPUT', message: 'Workflow input must be JSON-compatible data.' });
    }

    let step: BranchPlanStep = validation.firstStep;
    while (step.kind === 'node' || step.kind === 'condition') {
      const beforeNode = cancellationError();
      if (beforeNode) return stop('cancelled', beforeNode);

      // The planner and node lookup share the same validated graph snapshot.
      const { result, next } = await runNode(step, validation.nodeById.get(step.nodeId)!, input, signal, deadline, cancellationError, actions);
      nodes.push(result);
      if (next === undefined) return stop(result.status, result.error);
      input = result.output;
      step = next;
    }
    return { status: 'success', output: input, nodes, ...finish() };
  } finally {
    clearTimeout(timer);
  }
}
