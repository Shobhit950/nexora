import { Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useDemo } from '../../demo/DemoProvider';
import { demoWorkflowList } from '../../demo/demoData';
import { isExecutionUuid } from '../../services/executionHistoryApi';
import { listWorkflows, type WorkflowList } from '../../services/workflowApi';
import { shortExecutionId } from '../workflow-editor/executionPresentation';

export function ExecutionWorkflowFilter({ selected, name, apply }: {
  selected: string;
  name?: string;
  apply: (id: string) => void;
}) {
  const demo = useDemo();
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [result, setResult] = useState<{ term: string; data?: WorkflowList }>();
  const input = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const id = useId();
  const term = value.trim();
  const exact = isExecutionUuid(term);
  const searching = focused && term.length > 0 && !exact;
  const current = result?.term === term ? result : undefined;

  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const filters = { search: term, limit: 8 };
      (demo ? Promise.resolve(demoWorkflowList(demo.workflows, filters)) : listWorkflows(filters, controller.signal)).then(data => {
        if (!controller.signal.aborted) setResult({ term, data });
      }, () => {
        if (!controller.signal.aborted) setResult({ term });
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [demo, searching, term]);

  function choose(workflowId: string) {
    apply(workflowId);
    setValue('');
    setInvalid(false);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <form className="history-workflow-filter"
      onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && searching) {
          event.preventDefault();
          input.current?.focus({ preventScroll: true });
          setFocused(false);
        }
      }}
      onSubmit={event => {
        event.preventDefault();
        if (exact) choose(term);
        else if (current?.data?.items.length === 1 && current.data.pagination.total === 1) choose(current.data.items[0].id);
        else setInvalid(true);
      }}>
      <label className="history-filter-field">
        <span className="sr-only">Search workflow name or enter a workflow ID</span>
        <Search size={15} aria-hidden="true" />
        <input ref={input} value={value} maxLength={120} autoComplete="off"
          placeholder={selected ? (name ?? 'Workflow ' + shortExecutionId(selected)) : 'Search workflow name or paste ID'}
          aria-controls={searching ? id : undefined}
          aria-invalid={invalid}
          aria-describedby={invalid ? id + '-hint' : undefined}
          onChange={event => { setValue(event.target.value); setFocused(true); setInvalid(false); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && first.current) { event.preventDefault(); first.current.focus(); }
          }} />
      </label>
      {exact && <button type="submit" className="history-button">Apply ID</button>}
      {selected && <button type="button" className="history-button" onClick={() => choose('')}>Clear workflow</button>}
      {searching && <div className="history-workflow-options" id={id}>
        {!current ? <p role="status">Searching workflows…</p>
          : !current.data ? <p role="status">Unable to search workflows. You can still enter an exact workflow ID.</p>
          : !current.data.items.length ? <p role="status">No workflows match this name.</p>
          : <>
            <ul aria-label="Matching workflows">
              {current.data.items.map((workflow, index) => <li key={workflow.id}>
                <button ref={index === 0 ? first : undefined} type="button" title={workflow.id} onClick={() => choose(workflow.id)}>
                  <strong>{workflow.name}</strong><code>{shortExecutionId(workflow.id)}</code>
                </button>
              </li>)}
            </ul>
            {current.data.pagination.total > current.data.items.length && <p>Refine the name to narrow your results.</p>}
          </>}
      </div>}
      {invalid && <small className="history-error" id={id + '-hint'} role="alert">Choose a matching workflow or enter a full workflow ID.</small>}
    </form>
  );
}
