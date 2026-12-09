import { ArrowRight, CircleAlert, LoaderCircle, Sparkles, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { generateWorkflowDraft, invalidWorkflowDraftMessage, workflowGenerationError } from '../../services/aiWorkflowApi';
import { readGeneratedWorkflow, type GeneratedWorkflow } from './generatedWorkflow';
import { nodeCatalog, type EditorGraph } from './graph';
import { WorkflowNodeIcon } from './WorkflowNodes';

const promptLimit = 2_000;

function DraftPreview({ draft, heading }: { draft: GeneratedWorkflow; heading: RefObject<HTMLHeadingElement | null> }) {
  const { graph, configurationNeeded } = draft;
  const labels = new Map(graph.nodes.map(node => {
    const label = nodeCatalog[node.type].label;
    return [node.id, graph.nodes.some(other => other.id !== node.id && other.type === node.type) ? `${label} (${node.id})` : label];
  }));

  return <section className="editor-ai-preview">
    <h3 ref={heading} tabIndex={-1}>{draft.name}</h3>
    {draft.description && <p>{draft.description}</p>}
    <div className="editor-ai-graph">
      <section>
        <h4>Nodes</h4>
        <ul>{graph.nodes.map(node => <li key={node.id}>
          <WorkflowNodeIcon kind={node.type} size={15} /> {labels.get(node.id)}
        </li>)}</ul>
      </section>
      <section>
        <h4>Connections</h4>
        {graph.edges.length ? <ul>{graph.edges.map(edge => <li key={edge.id}>
          <span>{labels.get(edge.source)}{edge.sourceHandle && <small> {edge.sourceHandle === 'true' ? '(True)' : '(False)'}</small>}</span>
          <ArrowRight size={13} aria-hidden="true" /><span className="sr-only"> to </span><span>{labels.get(edge.target)}</span>
        </li>)}</ul> : <p>No connections.</p>}
      </section>
    </div>
    {configurationNeeded.length > 0 && <div className="editor-run-warning">
      <CircleAlert size={17} aria-hidden="true" />
      <div>
        <h4>Configuration needed</h4>
        <ul>{configurationNeeded.map(notice => <li key={notice.nodeId + ':' + notice.field}>
          <strong>{labels.get(notice.nodeId)}</strong> {notice.message}
        </li>)}</ul>
      </div>
    </div>}
    <p>Applying replaces the canvas. Use Save workflow to keep the changes.</p>
  </section>;
}

export function AiWorkflowDialog({ dirty, onApply, onClose, onRequestError }: {
  dirty: boolean;
  onApply: (graph: EditorGraph) => void;
  onClose: () => void;
  onRequestError: (error: unknown) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [prompt, setPrompt] = useState('');
  const [draft, setDraft] = useState<GeneratedWorkflow>();
  const [loading, setLoading] = useState(false);
  const [promptError, setPromptError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [confirming, setConfirming] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    input.current?.focus();
    return () => {
      pending.current?.abort();
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (confirming) back.current?.focus();
    else if (draft) heading.current?.focus();
  }, [confirming, draft]);

  function close() {
    pending.current?.abort();
    onClose();
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || confirming) return;
    const text = prompt.trim();
    if (!text || prompt.length > promptLimit) {
      setPromptError(text ? 'Keep your prompt within 2,000 characters.' : 'Describe the workflow you want to generate.');
      input.current?.focus();
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setPromptError('');
    setRequestError('');
    setDraft(undefined);
    try {
      const response = await generateWorkflowDraft(text, controller.signal);
      if (controller.signal.aborted) return;
      const nextDraft = readGeneratedWorkflow(response);
      if (nextDraft) setDraft(nextDraft);
      else setRequestError(invalidWorkflowDraftMessage);
    } catch (error) {
      onRequestError(error);
      if (!controller.signal.aborted) setRequestError(workflowGenerationError(error));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function apply() {
    if (!draft) return;
    if (dirty && !confirming) setConfirming(true);
    else onApply(draft.graph);
  }

  return <dialog ref={dialog} className="editor-run-dialog editor-ai-dialog" aria-labelledby={id + '-title'}
    aria-describedby={id + (confirming ? '-replace' : '-intro')}
    onCancel={event => { event.preventDefault(); close(); }}>
    <form className="editor-run-form" noValidate onSubmit={event => void generate(event)}>
      <header className="editor-run-header">
        <div><h2 id={id + '-title'}>Generate with AI</h2>
          <p id={id + '-intro'}>Describe an automation and preview the workflow draft.</p></div>
        <button type="button" className="editor-button editor-run-icon" aria-label="Close AI generator" onClick={close}><X size={18} aria-hidden="true" /></button>
      </header>
      {confirming ? <>
        <p id={id + '-replace'} className="editor-run-warning" role="alert"><CircleAlert size={17} aria-hidden="true" />
          Applying this draft replaces your unsaved canvas changes. You can undo the replacement in the editor.</p>
        <footer className="editor-run-dialog-actions">
          <button ref={back} type="button" className="editor-button" onClick={() => setConfirming(false)}>Back to preview</button>
          <button type="button" className="editor-button editor-button-primary" onClick={apply}>Replace canvas</button>
        </footer>
      </> : <>
        <div className="editor-run-field editor-ai-prompt">
          <label htmlFor={id + '-prompt'}>Workflow prompt</label>
          <textarea id={id + '-prompt'} ref={input} value={prompt} required maxLength={promptLimit} readOnly={loading}
            placeholder="When a webhook receives a lead, save it and send a welcome email."
            onChange={event => { setPrompt(event.target.value); setPromptError(''); setRequestError(''); setDraft(undefined); }}
            aria-invalid={Boolean(promptError)} aria-describedby={id + '-length' + (promptError ? ' ' + id + '-prompt-error' : '')} />
          <p id={id + '-length'} className="editor-ai-length">{prompt.length.toLocaleString()} / 2,000 characters</p>
          {promptError && <p className="editor-run-field-error" role="alert" id={id + '-prompt-error'}>{promptError}</p>}
        </div>
        {requestError && <p className="editor-alert" role="alert"><CircleAlert size={17} aria-hidden="true" />{requestError}</p>}
        <span className="sr-only" role="status">{loading ? 'Generating workflow draft…' : draft ? 'Workflow draft ready to preview.' : ''}</span>
        {draft && <DraftPreview draft={draft} heading={heading} />}
        <footer className="editor-run-dialog-actions">
          <button type="button" className="editor-button" onClick={close}>Cancel</button>
          <button type="submit" className={'editor-button' + (draft ? '' : ' editor-button-primary')} disabled={loading}>
            {loading ? <LoaderCircle size={16} className="spinner" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            {loading ? 'Generating…' : draft ? 'Generate again' : 'Generate'}
          </button>
          {draft && <button type="button" className="editor-button editor-button-primary" onClick={apply}>Apply to Editor</button>}
        </footer>
      </>}
    </form>
  </dialog>;
}
