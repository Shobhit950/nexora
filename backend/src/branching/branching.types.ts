import type { WorkflowEdge } from '../db/workflow.types';
import type { BranchingFailure } from './branching-error';
import type { BranchingNode } from './branching.schema';

export type BranchLabel = 'true' | 'false';
export type OutgoingEdges = ReadonlyMap<BranchLabel | null, WorkflowEdge>;

export type ValidatedBranchingGraph = {
  triggerId: string;
  nodes: ReadonlyMap<string, BranchingNode>;
  outgoing: ReadonlyMap<string, OutgoingEdges>;
};

export type ConditionDecision = {
  nodeId: string;
  result: boolean;
  branch: BranchLabel;
  selectedEdge: { edgeId: string; targetNodeId: string } | null;
};

export type BranchPlan = {
  selectedNodeIds: string[];
  decisions: ConditionDecision[];
  excludedNodeIds: string[];
};

export type BranchPlanProgress =
  | { kind: 'node'; nodeId: string; nodeType: Exclude<BranchingNode['type'], 'condition'>; advance(): BranchPlanProgress }
  | { kind: 'condition'; nodeId: string; advance(input?: unknown): (BranchPlanProgress & { decision: ConditionDecision }) | BranchingFailure }
  | { kind: 'complete'; plan: BranchPlan };

export type BranchPlanStep = BranchPlanProgress | BranchingFailure;
