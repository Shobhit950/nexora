import { Sparkles } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { demoTemplates, templateGraph } from '../../services/demoWorkflow';
import type { EditorGraph } from './graph';

export function DemoTemplatesDialog({ onApply, onClose }: { onApply: (graph: EditorGraph) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog className="editor-run-dialog" ref={dialog} aria-labelledby="demo-templates-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="editor-run-form">
      <header className="editor-run-header">
        <div><h2 id="demo-templates-title"><Sparkles size={16} aria-hidden="true" /> Simulated AI templates</h2>
          <p>Choose a sample draft to replace the canvas. You can undo the change.</p></div>
      </header>
      {demoTemplates.map(template => <button className="editor-button demo-template" key={template.id}
        type="button" onClick={() => onApply(templateGraph(template))}>
        <strong>{template.name}</strong><small>{template.description}</small>
      </button>)}
      <footer className="editor-run-dialog-actions">
        <button type="button" className="editor-button" onClick={onClose}>Cancel</button>
      </footer>
    </div>
  </dialog>;
}
