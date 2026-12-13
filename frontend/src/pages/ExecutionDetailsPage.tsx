import { ArrowLeft, ChevronDown, CircleAlert, Copy, History, Shield } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { isAxiosError } from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useDemo } from '../demo/DemoProvider';
import { demoPaths, type DemoExecution } from '../demo/demoData';
import { authError } from '../auth/api';
import { ExecutionStatusBadge } from '../components/dashboard/ExecutionStatusBadge';
import { copyRunJson, runDuration, runTime } from '../components/workflow-editor/executionPresentation';
import { nodeCatalog } from '../components/workflow-editor/graph';
import { executionSourceLabel, getExecution, isExecutionUuid, type ExecutionDetails, type ExecutionStep, type HistoricalPayload } from '../services/executionHistoryApi';
import { useExecutionRequest } from '../services/useExecutionRequest';
import './executionHistory.css';

function PayloadMetadata({ input, output }: { input: HistoricalPayload; output: HistoricalPayload | null }) {
  return (
    <div className="history-payloads">
      <p><Shield size={15} aria-hidden="true" /> Payload redacted for privacy</p>
      <dl><div><dt>Input type</dt><dd>{input.type}</dd></div>
        <div><dt>Output type</dt><dd>{output?.type ?? 'No output recorded'}</dd></div></dl>
    </div>
  );
}

function ExecutionError({ code, message }: { code: string | null; message: string | null }) {
  return code || message ? <div className="history-run-error"><CircleAlert size={18} aria-hidden="true" />
    <div>{code && <code>{code}</code>}{message && <p>{message}</p>}</div></div> : null;
}

function DemoPayload({ payload }: { payload: DemoExecution['demoPayload'] }) {
  return <div className="history-payloads">
    <strong>Simulated input</strong><pre className="demo-payload">{JSON.stringify(payload.input, null, 2)}</pre>
    <strong>Simulated output</strong><pre className="demo-payload">{JSON.stringify(payload.output, null, 2)}</pre>
  </div>;
}

function StepDetails({ step, payload }: { step: ExecutionStep; payload?: DemoExecution['demoPayload'] | undefined }) {
  return (
    <li className="dashboard-surface">
      <details className="history-step">
        <summary>
          <span className="history-step-order" aria-label={'Step ' + (step.stepOrder + 1)}>{step.stepOrder + 1}</span>
          <span className="history-step-name"><strong>{nodeCatalog[step.nodeType]?.label ?? step.nodeType}</strong>
            <code title={step.nodeId}>{step.nodeId}</code></span>
          <ExecutionStatusBadge status={step.status} />
          <span className="history-step-duration">{runDuration(step.durationMs)}</span>
          <ChevronDown className="history-step-chevron" size={17} aria-hidden="true" />
        </summary>
        <div className="history-step-body">
          <ExecutionError code={step.errorCode} message={step.errorMessage} />
          {typeof step.conditionResult === 'boolean' && <p>Condition evaluated to {String(step.conditionResult)}.</p>}
          {payload ? <DemoPayload payload={payload} /> : <PayloadMetadata input={step.input} output={step.output} />}
        </div>
      </details>
    </li>
  );
}

function ExecutionReport({ run }: { run: ExecutionDetails | DemoExecution }) {
  const demo = 'demoPayload' in run ? run : undefined;
  const [copyStatus, setCopyStatus] = useState('');
  const counts = { success: 0, failed: 0, cancelled: 0 };
  for (const step of run.steps) counts[step.status]++;
  return (
    <>
      <header className="history-heading">
        <div><h1>{run.workflowNameSnapshot}</h1>
          {run.workflowId ? <Link className="history-link" to={(demo ? demoPaths.workflows : '/dashboard/workflows') + '/' + run.workflowId}>Open workflow</Link>
            : <p>Deleted workflow</p>}</div>
        <ExecutionStatusBadge status={run.status} />
      </header>
      <section className="dashboard-surface history-summary" aria-label="Execution summary">
        <div className="history-summary-id">
          <div><span>Execution ID</span><code title={run.id}>{run.id}</code></div>
          <button type="button" className="history-button" aria-label="Copy execution ID" onClick={async event => {
            const copied = await copyRunJson(run.id, event.currentTarget);
            setCopyStatus(copied ? 'Execution ID copied.' : 'Copy unavailable. Select the execution ID to copy it.');
          }}><Copy size={16} aria-hidden="true" /> Copy</button>
        </div>
        <span className="history-copy-status" role="status">{copyStatus}</span>
        <dl className="history-summary-grid">
          <div><dt>Trigger</dt><dd>{executionSourceLabel[run.source]}</dd></div>
          <div><dt>Duration</dt><dd>{runDuration(run.durationMs)}</dd></div>
          <div><dt>Started</dt><dd><time dateTime={run.startedAt} title={run.startedAt}>{runTime(run.startedAt)}</time></dd></div>
          <div><dt>Finished</dt><dd><time dateTime={run.finishedAt} title={run.finishedAt}>{runTime(run.finishedAt)}</time></dd></div>
        </dl>
        <ExecutionError code={run.errorCode} message={run.errorMessage} />
        {demo ? <DemoPayload payload={demo.demoPayload} /> : <PayloadMetadata input={run.input} output={run.output} />}
      </section>
      <section className="history-steps-section" aria-labelledby="history-steps-title">
        <header className="history-steps-heading">
          <h2 id="history-steps-title">Execution steps</h2>
          <ul className="history-step-counts" aria-label="Step outcomes">
            <li data-status="success">{counts.success} succeeded</li>
            <li data-status="failed">{counts.failed} failed</li>
            <li data-status="cancelled">{counts.cancelled} cancelled</li>
          </ul>
        </header>
        {run.steps.length ? <ol className="history-steps">{run.steps.map((step, index) => <StepDetails key={step.id} step={step} payload={demo?.stepPayloads[index]} />)}</ol>
          : <p className="dashboard-surface history-no-steps">No steps were recorded for this execution.</p>}
      </section>
    </>
  );
}

export function ExecutionDetailsPage() {
  const demo = useDemo();
  const { id = '' } = useParams();
  const { search } = useLocation();
  const valid = isExecutionUuid(id);
  const reduced = useReducedMotion();
  const demoRun = demo?.runs.find(run => run.id === id);
  const load = useCallback((signal: AbortSignal) => demo ? Promise.resolve(demoRun)
    : valid ? getExecution(id, signal) : Promise.resolve(undefined), [demo, demoRun, id, valid]);
  const { data, error, status, refresh } = useExecutionRequest(load);
  const httpStatus = isAxiosError(error) ? error.response?.status : undefined;
  const missing = httpStatus === 404 || Boolean(demo && !demoRun);
  const invalid = !valid || httpStatus === 400;
  const back = { pathname: demo ? demoPaths.executions : '/dashboard/executions', search };

  useEffect(() => { document.title = data ? data.workflowNameSnapshot + ' · Execution | Nexora' : 'Execution | Nexora'; }, [data]);

  return (
    <motion.div className="history-page" initial={reduced ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
      <Link className="history-link history-back" to={back}><ArrowLeft size={17} aria-hidden="true" /> Execution History</Link>
      {invalid || missing ? (
        <section className="dashboard-surface history-state">
          <History aria-hidden="true" /><h1>{invalid ? 'Invalid execution ID' : 'Execution unavailable'}</h1>
          <p>{invalid ? 'Open a run from Execution History or check the ID in the link.' : 'This execution could not be found in your history.'}</p>
        </section>
      ) : status === 'loading' ? (
        <div className="dashboard-surface history-skeleton" role="status">
          <span className="sr-only">Loading execution details…</span>
          {[0, 1, 2].map(index => <div key={index} aria-hidden="true"><i /><i /><i /></div>)}
        </div>
      ) : status === 'error' ? (
        <section className="dashboard-surface history-state">
          <CircleAlert aria-hidden="true" /><h1 role="alert">{authError(error, 'Unable to load this execution.').message}</h1>
          <button type="button" className="history-button" onClick={refresh}>Retry</button>
        </section>
      ) : data && <ExecutionReport key={data.id} run={data} />}
    </motion.div>
  );
}
