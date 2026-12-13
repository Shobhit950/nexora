import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { demoExecution, demoStorageKey, resetDemoState, type DemoState } from './demoData';
import type { ExecutionSource } from '../services/executionHistoryApi';
import type { WorkflowJson, WorkflowRunReport } from '../services/workflowExecution';
import type { CreateWorkflowInput, UpdateWorkflowInput, Workflow } from '../services/workflowApi';
import type { SlackStatus } from '../services/slackApi';

function loadState(): DemoState {
  try {
    const raw = window.sessionStorage.getItem(demoStorageKey);
    if (raw && raw.length < 3_000_000) {
      const state = JSON.parse(raw) as DemoState;
      if (Array.isArray(state.workflows) && Array.isArray(state.runs) && state.slack) return state;
    }
  } catch { /* Local state remains available without browser storage. */ }
  return resetDemoState();
}

type DemoWorkspace = DemoState & {
  revision: number;
  reset: () => void;
  create: (input: CreateWorkflowInput) => Workflow;
  update: (id: string, patch: UpdateWorkflowInput) => Workflow;
  duplicate: (id: string) => Workflow;
  remove: (id: string) => void;
  record: (report: WorkflowRunReport, input: WorkflowJson, source: ExecutionSource) => string;
  setSlack: (status: SlackStatus) => void;
};

const DemoContext = createContext<DemoWorkspace | null>(null);
export const useDemo = () => useContext(DemoContext);

export function DemoProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(loadState);
  const [revision, bumpRevision] = useState(0);
  useEffect(() => {
    try { window.sessionStorage.setItem(demoStorageKey, JSON.stringify(state)); } catch { /* Keep changes in memory. */ }
  }, [state]);

  const demo = useMemo<DemoWorkspace>(() => {
    function add(input: CreateWorkflowInput, graph: Pick<Workflow, 'nodes' | 'edges'> = { nodes: [], edges: [] }) {
      if (state.workflows.length >= 25) throw new Error('The demo holds up to 25 workflows. Delete one to add another.');
      const timestamp = new Date().toISOString();
      const workflow: Workflow = { ...graph, id: crypto.randomUUID(), userId: 'portfolio-demo', name: input.name,
        description: input.description ?? null, status: 'draft', createdAt: timestamp, updatedAt: timestamp };
      setState(current => ({ ...current, workflows: [workflow, ...current.workflows] }));
      return workflow;
    }
    function read(id: string) {
      const workflow = state.workflows.find(item => item.id === id);
      if (!workflow) throw new Error('This demo workflow no longer exists.');
      return workflow;
    }
    return {
      ...state, revision,
      reset() {
        setState(resetDemoState());
        bumpRevision(value => value + 1);
      },
      create: input => add(input),
      update(id, patch) {
        const { disableSchedule: _unused, ...changes } = patch;
        const workflow = { ...read(id), ...changes, updatedAt: new Date().toISOString() };
        setState(current => ({ ...current, workflows: current.workflows.map(item => item.id === id ? workflow : item) }));
        return workflow;
      },
      duplicate(id) {
        const source = read(id);
        return add({ name: source.name.slice(0, 113) + ' (copy)', ...(source.description && { description: source.description }) },
          { nodes: source.nodes, edges: source.edges });
      },
      remove(id) {
        setState(current => ({ ...current, workflows: current.workflows.filter(item => item.id !== id),
          runs: current.runs.map(run => run.workflowId === id ? { ...run, workflowId: null } : run) }));
      },
      record(report, input, source) {
        const run = demoExecution(report, input, source);
        setState(current => ({ ...current, runs: [run, ...current.runs].slice(0, 60) }));
        return run.id;
      },
      setSlack(slack) { setState(current => ({ ...current, slack })); },
    };
  }, [state, revision]);

  return <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>;
}
