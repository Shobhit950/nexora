import type { ConditionDecision } from '../branching/branching.types';
import type { WorkflowJsonValue } from '../db/workflow.types';
import type { HttpRequestConfig } from '../validators/http-request.schema';
import type { EngineWorkflowNode } from '../validators/workflow-graph.schema';
import type { LeadWriter } from './executors/save-lead.executor';

export type ExecutionTrigger = 'manualTrigger' | 'webhookTrigger';

export type ExecutionOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Enable the HTTP Request node for this engine run. */
  enableHttpRequest?: boolean;
  /** Provided by a server-side entry point after resolving workflow ownership. */
  writeLead?: LeadWriter;
};

export type GraphIssue = {
  code: 'INVALID_CONFIGURATION' | 'TRIGGER_COUNT' | 'DUPLICATE_NODE_ID' | 'DUPLICATE_EDGE_ID'
    | 'UNKNOWN_NODE' | 'BRANCHING' | 'MERGING' | 'CYCLE' | 'TRIGGER_HAS_PREDECESSOR' | 'DISCONNECTED' | 'INVALID_EDGE_HANDLE';
  message: string;
  path?: string[];
  nodeId?: string;
  edgeId?: string;
};

export type ExecutionError =
  | { code: 'INVALID_GRAPH'; message: string; issues: GraphIssue[] }
  | {
    code: 'INVALID_INPUT' | 'INVALID_TIMEOUT' | 'INVALID_TRANSFORM_INPUT' | 'NODE_EXECUTION_FAILED'
      | 'ABORTED' | 'TIMEOUT';
    message: string;
  };

export type ExecutionStatus = 'success' | 'failed' | 'cancelled';

type Timing = {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
};

export type NodeExecutionResult = Timing & {
  nodeId: string;
  nodeType: EngineWorkflowNode['type'];
  input: WorkflowJsonValue;
  httpRequest?: Pick<HttpRequestConfig, 'method' | 'url'>;
} & (
  | { status: 'success'; output: WorkflowJsonValue; conditionDecision?: ConditionDecision }
  | { status: 'failed' | 'cancelled'; error: ExecutionError }
);

export type ExecutionResult = Timing & {
  nodes: NodeExecutionResult[];
} & (
  | { status: 'success'; output: WorkflowJsonValue }
  | { status: 'failed' | 'cancelled'; output: null; error: ExecutionError }
);
