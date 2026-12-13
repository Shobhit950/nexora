import {
  ArrowRight, Cable, Check, ChevronRight, CircleAlert, Globe2, Hexagon, Info, LogOut, Monitor, Moon,
  Palette, RotateCcw, Settings, ShieldCheck, SlidersHorizontal, Sun, UserRound, Workflow,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useDemo } from '../demo/DemoProvider';
import { demoAccount, demoPaths } from '../demo/demoData';
import type { User } from '../auth/api';
import { useSignOut } from '../auth/useSignOut';
import { DashboardAvatar } from '../components/dashboard/DashboardAvatar';
import { IntegrationBrand } from '../components/integrations/IntegrationCard';
import { IntegrationStatusBadge } from '../components/integrations/IntegrationStatusBadge';
import { integrationCatalog, integrationStatusFallbacks } from '../integrations/catalog';
import { availableTimeZones, themes, usePreferences, type Theme } from '../preferences/preferences';
import { useSlackStatus } from '../services/useSlackStatus';
import { version } from '../../package.json';
import './integrations.css';
import './settings.css';

const sections = [
  { id: 'profile', title: 'Profile', icon: UserRound, description: 'View the account details associated with your Nexora workspace.' },
  { id: 'appearance', title: 'Appearance', icon: Palette, description: 'Choose how Nexora looks when you use this browser.' },
  { id: 'preferences', title: 'Preferences', icon: SlidersHorizontal, description: 'Set your time zone for workflow and execution lists.' },
  { id: 'security', title: 'Security', icon: ShieldCheck, description: 'Review and manage your current signed-in session.' },
  { id: 'integrations', title: 'Integrations', icon: Cable, description: 'Review the providers available for your workflows.' },
  { id: 'about', title: 'About', icon: Info, description: 'Product information and capabilities.' },
] as const;

const themeOptions = {
  light: { label: 'Light', description: 'Bright surfaces', icon: Sun },
  dark: { label: 'Dark', description: 'Dim surfaces', icon: Moon },
  system: { label: 'System', description: 'Follows your device', icon: Monitor },
} satisfies Record<Theme, { label: string; description: string; icon: typeof Sun }>;

function Profile({ user }: { user: User }) {
  return (
    <>
      <div className="settings-profile">
        <DashboardAvatar name={user.name} />
        <dl className="settings-profile-details">
          <div><dt>Full name</dt><dd>{user.name}</dd></div>
          <div><dt>Email address</dt><dd>{user.email}</dd></div>
        </dl>
      </div>
    </>
  );
}

function StorageNotice() {
  const { canPersist } = usePreferences();
  return !canPersist && (
    <p className="settings-message" role="status"><CircleAlert size={16} aria-hidden="true" />
      Browser storage is unavailable. Changes apply for this visit.
    </p>
  );
}

function Appearance() {
  const { theme, colorMode, setTheme } = usePreferences();
  return (
    <div className="settings-control-group">
      <fieldset>
        <legend>Color theme</legend>
        <div className="settings-theme-options">
          {themes.map(value => {
            const { label, description, icon: Icon } = themeOptions[value];
            return (
              <label className="settings-theme-option" key={value}>
                <input className="sr-only" type="radio" name="nexora-theme" value={value}
                  checked={theme === value} onChange={() => setTheme(value)} aria-describedby={`theme-${value}-description`} />
                <span className="settings-theme-preview" data-preview={value} aria-hidden="true"><i /><i /><i /></span>
                <span className="settings-theme-label"><Icon size={16} aria-hidden="true" />{label}
                  {theme === value && <Check className="settings-theme-selected" size={16} aria-hidden="true" />}
                </span>
                <span id={`theme-${value}-description`} className="settings-theme-note">{description}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <p className="settings-hint">
        {theme === 'system' ? `System is using the ${colorMode} theme. ` : ''}Your choice applies to this account in this browser.
      </p>
      <StorageNotice />
    </div>
  );
}

function TimeZonePreferences() {
  const { timeZone, defaultTimeZone, setTimeZone, resetTimeZone } = usePreferences();
  const [didReset, setDidReset] = useState(false);
  return (
    <div className="settings-control-group">
      <label htmlFor="settings-timezone" className="settings-field-label">Time zone</label>
      <div className="settings-select">
        <Globe2 size={17} aria-hidden="true" />
        <select id="settings-timezone" value={timeZone} aria-describedby="settings-timezone-help"
          onChange={event => { setDidReset(false); setTimeZone(event.target.value); }}>
          {availableTimeZones(defaultTimeZone, timeZone).map(zone => (
            <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}{zone === defaultTimeZone ? ' (browser default)' : ''}</option>
          ))}
        </select>
      </div>
      <p id="settings-timezone-help" className="settings-hint">
        Saved for this account in this browser. This setting only changes how timestamps are displayed in lists.
      </p>
      <div className="settings-actions settings-with-divider">
        <button type="button" className="settings-button" onClick={() => { resetTimeZone(); setDidReset(true); }}>
          <RotateCcw size={16} aria-hidden="true" /> Reset preferences
        </button>
        {didReset && <p role="status" className="settings-hint">Restored your browser’s default time zone.</p>}
      </div>
      <StorageNotice />
    </div>
  );
}

function Security({ user }: { user: User }) {
  const { signOut, busy, error } = useSignOut();
  return (
    <div className="settings-control-group">
      <div className="settings-session">
        <span className="settings-emblem" aria-hidden="true"><ShieldCheck size={19} /></span>
        <div><strong>Current session</strong><p>Signed in as {user.email}</p></div>
        <span className="settings-session-status"><Check size={14} aria-hidden="true" /> Active</span>
      </div>
      <div className="settings-actions settings-with-divider">
        <button type="button" className="settings-button settings-signout" aria-busy={busy} disabled={busy} onClick={signOut}>
          <LogOut size={16} aria-hidden="true" /> {busy ? 'Signing out…' : 'Sign out'}
        </button>
        {error && <p role="alert" className="settings-message">{error}</p>}
      </div>
    </div>
  );
}

function Integrations() {
  const demo = useDemo();
  const { status, loading, loadFailed, refresh } = useSlackStatus();
  return (
    <>
      <ul className="settings-integrations">
        {integrationCatalog.map(provider => (
          <li key={provider.id} data-provider={provider.id}>
            <IntegrationBrand provider={provider.id} />
            <div><strong>{provider.name}</strong><span>{provider.guidance.availability}</span></div>
            {provider.id === 'slack' && loading ? <span role="status" className="settings-hint">Checking Slack status…</span>
              : <IntegrationStatusBadge status={provider.id === 'slack'
                ? status ? { source: 'backend', state: status.state } : { source: 'unverified', state: 'unavailable' }
                : integrationStatusFallbacks[provider.id]} />}
          </li>
        ))}
      </ul>
      {loadFailed && (
        <div className="settings-actions">
          <p className="settings-message" role="alert">Unable to read Slack connection status.</p>
          <button type="button" className="settings-button" onClick={refresh}><RotateCcw size={16} aria-hidden="true" /> Retry status</button>
        </div>
      )}
      <div className="settings-actions settings-with-divider">
        <Link to={demo ? demoPaths.integrations : "/dashboard/integrations"} className="settings-button">
          Manage integrations <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </>
  );
}

function About() {
  return (
    <div className="settings-control-group">
      <div className="settings-session">
        <span className="brand-mark" aria-hidden="true"><Hexagon size={24} strokeWidth={2.5} /><Workflow size={13} strokeWidth={2.5} /></span>
        <div><strong>Nexora</strong><p>AI-powered workflow automation</p></div>
        <span className="settings-version">Frontend v{version}</span>
      </div>
      <ul className="settings-capabilities">
        <li><Check size={16} aria-hidden="true" /> Build workflows visually or start with an AI-generated graph.</li>
        <li><Check size={16} aria-hidden="true" /> Run workflows manually or through signed webhooks.</li>
        <li><Check size={16} aria-hidden="true" /> Review execution history and inspect individual steps.</li>
        <li><Check size={16} aria-hidden="true" /> Send Slack messages and email from supported workflow actions.</li>
      </ul>
    </div>
  );
}

export function SettingsPage() {
  const demo = useDemo();
  return demo ? <SettingsView user={demoAccount} simulated /> : <AuthenticatedSettings />;
}

function AuthenticatedSettings() {
  const { user } = useAuth();
  return <SettingsView user={user} />;
}

function SettingsView({ user, simulated = false }: { user: User | null; simulated?: boolean }) {
  const [params] = useSearchParams();
  const section = sections.find(item => item.id === params.get('section')) ?? sections[0];
  const { id, title, description, icon: Icon } = section;
  const heading = useRef<HTMLHeadingElement>(null);
  const lastSection = useRef(id);

  useEffect(() => { document.title = 'Settings | Nexora'; }, []);
  useEffect(() => {
    if (lastSection.current === id) return;
    lastSection.current = id;
    heading.current?.focus();
  }, [id]);

  if (!user) return null;

  const content = {
    profile: <Profile user={user} />,
    appearance: <Appearance />,
    preferences: <TimeZonePreferences />,
    security: simulated ? <p className="settings-hint">The demo uses browser storage and has no authenticated session.</p> : <Security user={user} />,
    integrations: <Integrations />,
    about: <About />,
  };

  return (
    <div className="settings-page">
      <header className="settings-hero">
        <span className="settings-emblem" aria-hidden="true"><Settings size={22} /></span>
        <div><h1>Settings</h1><p>Manage your account, workspace appearance, and browser preferences.</p></div>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav dashboard-surface" aria-label="Settings sections">
          {sections.map(({ id: target, title, icon: SectionIcon }) => (
            <Link key={target} to={target === 'profile' ? (simulated ? demoPaths.settings : '/dashboard/settings') : `?section=${target}`}
              aria-current={id === target ? 'page' : undefined}>
              <SectionIcon size={17} aria-hidden="true" />{title}<ChevronRight size={15} aria-hidden="true" />
            </Link>
          ))}
        </nav>
        <section className="settings-panel dashboard-surface" aria-labelledby="settings-section-title">
          <header className="settings-panel-heading">
            <span className="settings-emblem" aria-hidden="true"><Icon size={19} /></span>
            <div>
              <h2 id="settings-section-title" tabIndex={-1} ref={heading}>{title}</h2>
              <p>{description}</p>
            </div>
          </header>
          <div className="settings-panel-body">{content[id]}</div>
        </section>
      </div>
    </div>
  );
}
