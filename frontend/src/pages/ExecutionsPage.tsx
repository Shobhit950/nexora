import { ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleMinus, CircleX, History, ListFilter, RefreshCw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useDemo } from '../demo/DemoProvider';
import { demoExecutionList, demoPaths } from '../demo/demoData';
import { authError } from '../auth/api';
import { Dropdown, type DropdownOption } from '../components/Dropdown';
import { ExecutionStatusBadge } from '../components/dashboard/ExecutionStatusBadge';
import { ExecutionWorkflowFilter } from '../components/dashboard/ExecutionWorkflowFilter';
import { HistoryId } from '../components/dashboard/HistoryId';
import { runDateOptions, runDuration, runStatusLabel } from '../components/workflow-editor/executionPresentation';
import { usePreferredDateFormat } from '../preferences/preferences';
import { executionSourceLabel, isExecutionUuid, listExecutions, type ExecutionStatus } from '../services/executionHistoryApi';
import { useExecutionRequest } from '../services/useExecutionRequest';
import './executionHistory.css';

const pageSize = 10;
const statusOptions = [
  { value: '', label: 'Any status', icon: ListFilter, tone: 'neutral' },
  { value: 'success', label: runStatusLabel.success, icon: CircleCheck, tone: 'green' },
  { value: 'failed', label: runStatusLabel.failed, icon: CircleX, tone: 'muted' },
  { value: 'cancelled', label: runStatusLabel.cancelled, icon: CircleMinus, tone: 'neutral' },
] satisfies readonly DropdownOption<ExecutionStatus | ''>[];

const dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;

export function ExecutionsPage() {
  const demo = useDemo();
  const conciseTime = usePreferredDateFormat(dateOptions);
  const exactTime = usePreferredDateFormat(runDateOptions);
  const [params, setParams] = useSearchParams();
  const rawStatus = params.get('status');
  const status = rawStatus && Object.hasOwn(runStatusLabel, rawStatus) ? rawStatus as ExecutionStatus : '';
  const rawWorkflow = params.get('workflowId') ?? '';
  const workflowId = isExecutionUuid(rawWorkflow) ? rawWorkflow : '';
  const candidate = Number(params.get('page'));
  const page = Number.isInteger(candidate) && candidate >= 1 && candidate <= 10_000 ? candidate : 1;
  const query = params.toString();
  const reduced = useReducedMotion();
  const load = useCallback((signal: AbortSignal) => {
    const filter = { page, limit: pageSize, status: status || undefined, workflowId: workflowId || undefined };
    return demo ? Promise.resolve(demoExecutionList(demo.runs, filter)) : listExecutions(filter, signal);
  }, [demo, page, status, workflowId]);
  const { data, error, status: requestStatus, refresh } = useExecutionRequest(load);
  const loading = requestStatus === 'loading';
  const filtered = Boolean(status || workflowId);
  const lastPage = Math.min(data?.pagination.totalPages ?? 0, 10_000);

  useEffect(() => { document.title = 'Executions | Nexora'; }, []);

  function updateFilters(nextStatus: ExecutionStatus | '', nextWorkflow: string, nextPage = 1) {
    const next = new URLSearchParams();
    if (nextStatus) next.set('status', nextStatus);
    if (nextWorkflow) next.set('workflowId', nextWorkflow);
    if (nextPage > 1) next.set('page', String(nextPage));
    if (next.toString() !== query) setParams(next);
  }

  return (
    <motion.div className="history-page" initial={reduced ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
      <header className="history-heading">
        <div><h1>Execution History</h1><p>{demo ? 'Review sample runs and your simulations.' : 'Review workflow runs, outcomes, and individual steps.'}</p></div>
        <button type="button" className="history-button" onClick={refresh} disabled={loading}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh
        </button>
      </header>
      <div className="dashboard-surface history-toolbar">
        <Dropdown<ExecutionStatus | ''> label="Filter by status" value={status} options={statusOptions}
          onChange={next => updateFilters(next, workflowId)} />
        <ExecutionWorkflowFilter selected={workflowId} name={data?.items.find(run => run.workflowId === workflowId)?.workflowNameSnapshot}
          apply={next => updateFilters(status, next)} />
        {filtered && <button type="button" className="history-link" onClick={() => updateFilters('', '')}>Clear filters</button>}
      </div>
      <section className="dashboard-surface history-results" aria-label="Saved executions" aria-busy={loading}>
        {loading ? (
          <div className="history-skeleton" role="status">
            <span className="sr-only">Loading executions…</span>
            {Array.from({ length: 5 }, (_, index) => <div key={index} aria-hidden="true"><i /><i /><i /></div>)}
          </div>
        ) : requestStatus === 'error' ? (
          <div className="history-state">
            <CircleAlert aria-hidden="true" /><h2 role="alert">{authError(error, 'Unable to load executions.').message}</h2>
            <button type="button" className="history-button" onClick={refresh}>Retry</button>
          </div>
        ) : !data?.items.length ? (
          <div className="history-state">
            <History aria-hidden="true" />
            <h2>{page > 1 ? 'No executions on this page' : filtered ? 'No matching executions' : 'No executions yet'}</h2>
            {page > 1 ? <button type="button" className="history-button"
              onClick={() => updateFilters(status, workflowId, lastPage || 1)}>Go to available results</button>
              : filtered ? <button type="button" className="history-button" onClick={() => updateFilters('', '')}>Clear filters</button>
              : <><p>Run a saved workflow to see its history here.</p><Link className="history-link" to={demo ? demoPaths.workflows : "/dashboard/workflows"}>Open My Workflows</Link></>}
          </div>
        ) : (
          <>
            <table className="history-table" role="table" aria-label="Executions, newest first">
              <thead role="rowgroup"><tr role="row"><th scope="col">Workflow</th><th scope="col">Status</th>
                <th scope="col" aria-sort="descending">Started</th><th scope="col">Duration</th><th scope="col">Execution ID</th>
              </tr></thead>
              <tbody role="rowgroup">
                {data.items.map(run => (
                  <tr key={run.id} role="row">
                    <td data-label="Workflow" role="cell">
                      <Link className="history-run-link" to={{ pathname: (demo ? demoPaths.executions : '/dashboard/executions') + '/' + run.id, search: query }}>
                        <span>{run.workflowNameSnapshot}</span><ArrowUpRight size={15} aria-hidden="true" />
                      </Link>
                      <small>{executionSourceLabel[run.source]}</small>
                      {run.workflowId ? <HistoryId id={run.workflowId} label="Workflow ID"
                        onFilter={() => run.workflowId && updateFilters(status, run.workflowId)} />
                        : <small>Deleted workflow</small>}
                    </td>
                    <td data-label="Status" role="cell"><ExecutionStatusBadge status={run.status} /></td>
                    <td data-label="Started" role="cell"><time dateTime={run.startedAt} title={exactTime.format(new Date(run.startedAt))}>{conciseTime.format(new Date(run.startedAt))}</time></td>
                    <td data-label="Duration" role="cell">{runDuration(run.durationMs)}</td>
                    <td data-label="Execution ID" role="cell"><HistoryId id={run.id} label="Execution ID" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <nav className="history-pagination" aria-label="Execution pages">
              <span>{data.pagination.total.toLocaleString()} executions · Page {page} of {lastPage}</span>
              <div>
                <button type="button" className="history-button" disabled={page <= 1}
                  onClick={() => updateFilters(status, workflowId, page - 1)}><ChevronLeft size={16} aria-hidden="true" /> Previous</button>
                <button type="button" className="history-button" disabled={page >= lastPage}
                  onClick={() => updateFilters(status, workflowId, page + 1)}>Next <ChevronRight size={16} aria-hidden="true" /></button>
              </div>
            </nav>
          </>
        )}
      </section>
    </motion.div>
  );
}
