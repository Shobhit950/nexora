import { Cable, ChartNoAxesCombined, FlaskConical, History, Menu, RotateCcw, Settings, Workflow } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DashboardSidebar } from '../components/dashboard/DashboardSidebar';
import { DemoProvider, useDemo } from '../demo/DemoProvider';
import { demoAccount, demoPaths } from '../demo/demoData';
import { PreferencesProvider } from '../preferences/PreferencesProvider';
import { savePreference } from '../preferences/preferences';
import type { DashboardOutletContext } from '../layouts/DashboardLayout';
import '../layouts/dashboard.css';
import './demo.css';

const links = [
  { to: demoPaths.workflows, label: 'My Workflows', icon: Workflow },
  { to: demoPaths.executions, label: 'Execution History', icon: History },
  { to: demoPaths.analytics, label: 'Analytics', icon: ChartNoAxesCombined },
  { to: demoPaths.integrations, label: 'Integrations', icon: Cable },
  { to: demoPaths.settings, label: 'Settings', icon: Settings },
];
const ignoreUnsaved = () => {};

function DemoWorkspace() {
  const demo = useDemo()!;
  const [focus, setEditorFocus] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  function reset() {
    savePreference(demoAccount.id, 'theme', null);
    savePreference(demoAccount.id, 'timezone', null);
    demo.reset();
    setEditorFocus(false);
    setCollapsed(false);
    void navigate('/demo', { replace: true });
  }
  const navigation = (mobile = false) => <nav className="dashboard-nav" aria-label="Demo workspace">
    {links.map(({ to, label, icon: Icon }) => {
      const atIndex = to === demoPaths.workflows && /^\/demo\/?$/.test(pathname);
      const NavigationLink = atIndex ? Link : NavLink;
      return <NavigationLink key={to} to={to} className="dashboard-nav-item" aria-label={label}
        aria-current={atIndex ? 'page' : undefined} onClick={mobile ? () => drawer.current?.close() : undefined}>
      <Icon size={19} aria-hidden="true" /><span className="dashboard-nav-label">{label}</span>
      {collapsed && !mobile && <span className="dashboard-sidebar-tip" aria-hidden="true">{label}</span>}
      </NavigationLink>;
    })}
  </nav>;
  return <PreferencesProvider key={demo.revision} accountId={demoAccount.id}>
    <div className="dashboard-shell demo-shell" data-editor-focus={focus}>
      <a className="dashboard-skip-link" href="#demo-main">Skip to content</a>
      <aside className="dashboard-sidebar" style={{ width: collapsed ? 72 : 224 }}>
        <DashboardSidebar collapsed={collapsed} onToggle={() => setCollapsed(value => !value)} demoNavigation={navigation()} />
      </aside>
      <dialog className="dashboard-drawer" ref={drawer} aria-label="Demo navigation"
        onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
        <DashboardSidebar onClose={() => drawer.current?.close()} demoNavigation={navigation(true)} />
      </dialog>
      <div className="dashboard-body">
        <header className="dashboard-header">
          <div className="dashboard-header-inner demo-header">
            <div className="demo-banner">
              <button className="dashboard-icon-button dashboard-mobile-toggle" type="button" aria-label="Open demo navigation"
                onClick={() => drawer.current?.showModal()}><Menu size={20} aria-hidden="true" /></button>
              <strong><FlaskConical size={17} aria-hidden="true" /> Demo Mode</strong>
              <span>Workflows and results are simulated in your browser.</span>
            </div>
            <div className="demo-controls">
              <button type="button" className="editor-button" onClick={reset}><RotateCcw size={16} aria-hidden="true" /> Reset Demo</button>
              <Link to="/" className="editor-button">Open Full Application</Link>
            </div>
          </div>
        </header>
        <main className="dashboard-main" id="demo-main" tabIndex={-1}>
          <Outlet context={{ setHasUnsavedChanges: ignoreUnsaved, setEditorFocus } satisfies DashboardOutletContext} />
        </main>
      </div>
    </div>
  </PreferencesProvider>;
}

export function DemoPage() {
  return <DemoProvider><DemoWorkspace /></DemoProvider>;
}
