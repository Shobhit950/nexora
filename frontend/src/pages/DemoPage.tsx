import { ReactFlowProvider } from '@xyflow/react';
import { FlaskConical, RotateCcw, Workflow as WorkflowIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DashboardSidebar } from '../components/dashboard/DashboardSidebar';
import { hydrateGraph } from '../components/workflow-editor/graph';
import type { DashboardOutletContext } from '../layouts/DashboardLayout';
import { PreferencesProvider } from '../preferences/PreferencesProvider';
import { themes, usePreferences, type Theme } from '../preferences/preferences';
import { demoTemplates, demoWorkflow, resetDemoGraphs, type DemoTemplate } from '../services/demoWorkflow';
import { WorkflowEditor } from './WorkflowEditorPage';
import '../layouts/dashboard.css';
import './demo.css';

const ignoreUnsaved = () => {};

function DemoWorkspace() {
  const [template, selectTemplate] = useState<DemoTemplate>(demoTemplates[0]);
  const [revision, setRevision] = useState(0);
  const [focus, setEditorFocus] = useState(false);
  const { theme, setTheme } = usePreferences();
  const workspace = useMemo<DashboardOutletContext>(() => ({ setHasUnsavedChanges: ignoreUnsaved, setEditorFocus }), []);
  const [example, setExample] = useState(() => demoWorkflow(demoTemplates[0]));
  function open(next: DemoTemplate) {
    setExample(demoWorkflow(next));
    selectTemplate(next);
    setRevision(value => value + 1);
  }
  function reset() {
    resetDemoGraphs();
    open(demoTemplates[0]);
  }
  const choose = <select aria-label="Sample workflow" value={template.id}
    onChange={event => {
      const next = demoTemplates.find(item => item.id === event.target.value);
      if (next && next !== template) open(next);
    }}>
    {demoTemplates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select>;

  return <div className="dashboard-shell demo-shell" data-editor-focus={focus}>
    <a className="dashboard-skip-link" href="#demo-editor">Skip to editor</a>
    <aside className="dashboard-sidebar">
      <DashboardSidebar demoNavigation={<nav className="dashboard-nav" aria-label="Demo workspace">
        <div className="dashboard-nav-item" aria-current="page"><WorkflowIcon size={19} aria-hidden="true" /> Workflow editor</div>
      </nav>} />
    </aside>
    <div className="dashboard-body">
      <header className="dashboard-header">
        <div className="dashboard-header-inner demo-header">
          <div className="demo-banner">
            <strong><FlaskConical size={17} aria-hidden="true" /> Demo Mode</strong>
            <span>Workflows and results are simulated in your browser.</span>
          </div>
          <Link to="/" className="editor-button">Open Full Application</Link>
        </div>
      </header>
      <main className="dashboard-main" id="demo-editor" tabIndex={-1}>
        <div className="demo-controls">
          {choose}
          <select aria-label="Demo theme" value={theme} onChange={event => setTheme(event.target.value as Theme)}>
            {themes.map(mode => <option key={mode} value={mode}>{mode[0].toUpperCase() + mode.slice(1)}</option>)}
          </select>
          <button type="button" className="editor-button" onClick={reset}><RotateCcw size={16} aria-hidden="true" /> Reset Demo</button>
        </div>
        <ReactFlowProvider key={revision}>
          <WorkflowEditor workflow={example} initialGraph={hydrateGraph(example)} demo={workspace} />
        </ReactFlowProvider>
      </main>
    </div>
  </div>;
}

export function DemoPage() {
  return <PreferencesProvider accountId="portfolio-demo"><DemoWorkspace /></PreferencesProvider>;
}
