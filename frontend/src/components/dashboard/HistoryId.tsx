import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { copyRunJson, shortExecutionId } from '../workflow-editor/executionPresentation';

export function HistoryId({ id, label, onFilter }: { id: string; label: string; onFilter?: () => void }) {
  const [feedback, setFeedback] = useState('');
  const copied = feedback === label + ' copied.';
  const copyLabel = 'Copy ' + label.charAt(0).toLowerCase() + label.slice(1);
  return (
    <span className="history-id">
      {onFilter ? <button type="button" className="history-workflow-id" title={id}
        aria-label={'Filter by workflow ID ' + id} onClick={onFilter}><code>{shortExecutionId(id)}</code></button>
        : <code title={id} aria-label={id}>{shortExecutionId(id)}</code>}
      <button type="button" className="history-id-copy" aria-label={copyLabel}
        title={feedback || copyLabel} onClick={async event => {
          const ok = await copyRunJson(id, event.currentTarget);
          setFeedback(ok ? label + ' copied.' : 'Copy unavailable.');
        }}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
      <span className="sr-only" role="status">{feedback}</span>
    </span>
  );
}
