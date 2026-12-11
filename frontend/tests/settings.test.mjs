import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import react from '@vitejs/plugin-react';
import { AxiosError } from 'axios';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  plugins: [react()],
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const { appRoutes } = await server.ssrLoadModule('/src/routes/appRoutes.ts');
const { AuthProvider } = await server.ssrLoadModule('/src/auth/AuthProvider.tsx');
const { api, login, logout } = await server.ssrLoadModule('/src/auth/api.ts');
const { DashboardAvatar } = await server.ssrLoadModule('/src/components/dashboard/DashboardAvatar.tsx');
const { renderToStaticMarkup } = await import('react-dom/server');

const settingsPath = '/dashboard/settings';
const owner = { id: 'account-a', name: 'Élodie  Santos', email: 'elodie@example.test' };
const other = { id: 'account-b', name: 'Morgan Lee', email: 'morgan@example.test' };
const workflowTime = '2026-12-11T10:00:00.000Z';
const workflow = { id: 'flow', name: 'Settings fixture', status: 'draft', createdAt: workflowTime, updatedAt: workflowTime };
const systemQuery = '(prefers-color-scheme: dark)';

async function mountSettings(t, {
  path = settingsPath, signedIn = true, storageUnavailable = false, slackUnavailable = false, logoutUnavailable = false,
} = {}) {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost:5173', pretendToBeVisual: true });
  const media = new window.EventTarget();
  media.matches = false;
  window.matchMedia = query => query === systemQuery ? media : ({
    matches: query === '(prefers-reduced-motion)', media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  if (storageUnavailable) {
    Object.defineProperty(window, 'localStorage', { get() { throw new window.DOMException('Blocked', 'SecurityError'); } });
  }
  const globals = {
    window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previousGlobals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);

  const calls = [];
  const previousAdapter = api.defaults.adapter;
  let activeUser = signedIn ? owner : null;
  api.defaults.adapter = async config => {
    calls.push(`${config.method} ${config.url}`);
    const respond = (data, status = 200) => ({ data, config, status, statusText: '', headers: {} });
    const reject = status => { throw new AxiosError('Fixture error', 'ERR_BAD_RESPONSE', config, undefined, respond({}, status)); };
    switch (config.url) {
      case '/api/auth/refresh': return activeUser ? respond({ accessToken: 'fixture-token' }) : reject(401);
      case '/api/auth/me': return respond(activeUser);
      case '/api/auth/login':
        activeUser = JSON.parse(config.data).email === owner.email ? owner : other;
        return respond({ ...activeUser, accessToken: 'fixture-token' });
      case '/api/auth/logout':
        if (logoutUnavailable) return reject(503);
        activeUser = null;
        return respond({});
      case '/api/integrations/slack':
        assert.equal(config.method, 'get');
        assert.equal(config.headers.get('Authorization'), 'Bearer fixture-token');
        if (slackUnavailable) return reject(503);
        return respond({ state: 'verified', verifiedAt: '2026-12-10T10:00:00.000Z' });
      case '/api/workflows':
        return respond({ items: [workflow], pagination: { page: 1, limit: 10, total: 1, totalPages: 1 } });
      case '/api/workflows/flow':
        return respond({ ...workflow, userId: owner.id, nodes: [], edges: [] });
      default:
        assert.fail(`Unexpected request ${config.method} ${config.url}`);
    }
  };

  const container = window.document.getElementById('root');
  const { createRoot } = await import('react-dom/client');
  let root;
  let router;
  async function unmount() {
    await act(() => root.unmount());
    router.dispose();
  }
  async function render(initialPath) {
    root = createRoot(container);
    router = createMemoryRouter(appRoutes, { initialEntries: [initialPath] });
    await act(() => root.render(createElement(AuthProvider, null, createElement(RouterProvider, { router }))));
  }
  t.after(async () => {
    await unmount();
    logoutUnavailable = false;
    await logout();
    api.defaults.adapter = previousAdapter;
    window.close();
    for (const [key, descriptor] of Object.entries(previousGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  await render(path);

  async function waitFor(read) {
    const deadline = Date.now() + 4000;
    let value;
    while (!(value = read()) && Date.now() < deadline) await act(() => setTimeout(20));
    assert.ok(value, 'Expected content to render');
    return value;
  }
  return {
    calls, container, window, waitFor,
    get router() { return router; },
    get mode() { return window.document.documentElement.dataset.theme; },
    get panel() { return container.querySelector('.settings-panel'); },
    async section(title) {
      const link = await waitFor(() => [...container.querySelectorAll('.settings-nav a')].find(item => item.textContent === title));
      await act(() => link.click());
      assert.equal(link.getAttribute('aria-current'), 'page');
      assert.equal(container.querySelector('#settings-section-title').textContent, title);
    },
    async button(label) {
      const button = await waitFor(() => [...container.querySelectorAll('.settings-panel button')].find(item => item.textContent.trim() === label));
      await act(() => button.click());
    },
    async chooseTheme(theme) {
      const radio = await waitFor(() => container.querySelector(`input[type="radio"][value="${theme}"]`));
      await act(() => radio.click());
      assert.ok(radio.checked);
    },
    async chooseTimeZone(value) {
      const select = await waitFor(() => container.querySelector('#settings-timezone'));
      await act(() => {
        select.value = value;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
      assert.equal(select.value, value);
    },
    async setDarkMode(matches) {
      await act(() => { media.matches = matches; media.dispatchEvent(new window.Event('change')); });
    },
    async reload() {
      const { pathname, search } = router.state.location;
      const currentUser = activeUser;
      await unmount();
      await logout();
      activeUser = currentUser;
      await render(pathname + search);
    },
    allowSlackStatus() { slackUnavailable = false; },
    allowLogout() { logoutUnavailable = false; },
  };
}

test('a signed-out Settings deep link uses the existing auth gate', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=security', signedIn: false });
  assert.equal(app.router.state.location.pathname, '/login');
  assert.ok(app.container.querySelector('form'));
  assert.equal(app.panel, null);
});

test('sidebar and section links support active state, back, forward, and a direct section reload', async t => {
  const app = await mountSettings(t, { path: '/dashboard/workflows' });
  const link = await app.waitFor(() => app.container.querySelector('aside a[aria-label="Settings"]'));
  assert.equal(link.getAttribute('href'), settingsPath);
  await act(() => link.click());
  await app.waitFor(() => app.panel);
  assert.equal(link.getAttribute('aria-current'), 'page');
  assert.equal(document.title, 'Settings | Nexora');
  await app.section('About');
  assert.equal(document.activeElement.id, 'settings-section-title');
  await act(() => app.router.navigate(-1));
  assert.equal(app.panel.querySelector('h2').textContent, 'Profile');
  await act(() => app.router.navigate(1));
  assert.equal(app.panel.querySelector('h2').textContent, 'About');
  await app.reload();
  assert.equal((await app.waitFor(() => app.panel?.querySelector('h2'))).textContent, 'About');
  assert.equal(app.router.state.location.search, '?section=about');
});

test('profile uses the restored session name and email and renders name-based initials', async t => {
  const app = await mountSettings(t);
  const profile = await app.waitFor(() => app.panel?.querySelector('dl'));
  assert.deepEqual([...profile.querySelectorAll('dd')].map(field => field.textContent), [owner.name, owner.email]);
  assert.equal(app.panel.querySelector('.dashboard-avatar').textContent, 'ÉS');
  assert.equal(app.panel.querySelector('form, input, button'), null);
  assert.ok(app.calls.includes('get /api/auth/me'));
  assert.match(renderToStaticMarkup(createElement(DashboardAvatar, { name: 'Ravi' })), />R<\/span>/);
  assert.match(renderToStaticMarkup(createElement(DashboardAvatar, { name: ' ' })), />\?<\/span>/);
});

test('theme selection persists and System tracks device changes without overriding explicit choices', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=appearance' });
  assert.equal(app.mode, 'dark');
  await app.chooseTheme('light');
  assert.equal(app.mode, 'light');
  await app.setDarkMode(true);
  assert.equal(app.mode, 'light');
  await app.reload();
  assert.ok(await app.waitFor(() => app.panel?.querySelector('input[value="light"]:checked')));
  assert.equal(app.mode, 'light');
  await app.chooseTheme('system');
  assert.equal(app.mode, 'dark');
  await app.setDarkMode(false);
  assert.equal(app.mode, 'light');
  await app.reload();
  assert.ok(await app.waitFor(() => app.panel?.querySelector('input[value="system"]:checked')));
  assert.equal(app.mode, 'light');
  await app.setDarkMode(true);
  assert.equal(app.mode, 'dark');
  await app.chooseTheme('dark');
  await app.setDarkMode(false);
  assert.equal(app.mode, 'dark');
});

test('the protected workflow editor applies and updates the selected canvas theme', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=appearance' });
  const { window } = app;
  Object.defineProperties(window.HTMLElement.prototype, {
    offsetWidth: { get: () => 800 },
    offsetHeight: { get: () => 480 },
  });
  const styles = window.document.createElement('style');
  styles.textContent = '.react-flow__pane { z-index: 1; }';
  window.document.head.append(styles);
  const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  window.ResizeObserver = globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  t.after(() => {
    if (observerDescriptor) Object.defineProperty(globalThis, 'ResizeObserver', observerDescriptor);
    else delete globalThis.ResizeObserver;
  });
  await app.chooseTheme('system');
  await act(() => app.router.navigate('/dashboard/workflows/flow'));
  const flow = await app.waitFor(() => app.container.querySelector('.react-flow'));
  const grid = await app.waitFor(() => flow.querySelector('.react-flow__background'));
  const dotColor = () => grid.style.getPropertyValue('--xy-background-pattern-color-props');
  assert.ok(flow.classList.contains('light'));
  assert.equal(dotColor(), '#c6b4d9');
  await app.setDarkMode(true);
  assert.ok(flow.classList.contains('dark'));
  assert.equal(dotColor(), '#554372');
});

test('time zone is saved, used for the workflow list, and reset to the browser default', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=preferences' });
  const select = () => app.panel?.querySelector('select');
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal((await app.waitFor(select)).value, browserZone);
  await app.chooseTimeZone('Asia/Tokyo');
  await app.reload();
  assert.equal((await app.waitFor(select)).value, 'Asia/Tokyo');
  await act(() => app.router.navigate('/dashboard/workflows'));
  const time = await app.waitFor(() => app.container.querySelector('main time'));
  const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tokyo' });
  assert.equal(time.textContent, 'Updated ' + expected.format(new Date(workflowTime)));
  await act(() => app.router.navigate(settingsPath + '?section=preferences'));
  await app.button('Reset preferences');
  assert.equal(select().value, browserZone);
  assert.match(app.panel.querySelector('[role="status"]').textContent, /default time zone/);
  await app.reload();
  assert.equal((await app.waitFor(select)).value, browserZone);
});

test('one account cannot inherit another account’s appearance or time zone', async t => {
  const app = await mountSettings(t);
  await app.section('Appearance');
  await app.chooseTheme('light');
  await app.section('Preferences');
  await app.chooseTimeZone('America/New_York');
  await app.section('Security');
  await app.button('Sign out');
  await act(() => login({ email: other.email, password: 'fixture' }));
  await act(() => app.router.navigate(settingsPath + '?section=preferences'));
  await app.waitFor(() => app.panel?.querySelector('select'));
  assert.equal(app.mode, 'dark');
  assert.equal(app.panel.querySelector('select').value, Intl.DateTimeFormat().resolvedOptions().timeZone);
  await app.section('Profile');
  assert.match(app.panel.textContent, /Morgan Lee/);
  assert.ok(!app.panel.textContent.includes(owner.email));
  await act(() => login({ email: owner.email, password: 'fixture' }));
  await act(() => app.router.navigate(settingsPath + '?section=preferences'));
  await app.waitFor(() => app.panel?.querySelector('select'));
  assert.equal(app.mode, 'light');
  assert.equal(app.panel.querySelector('select').value, 'America/New_York');
});

test('denied browser storage keeps both settings functional until reload', async t => {
  const app = await mountSettings(t, { storageUnavailable: true });
  await app.section('Appearance');
  await app.chooseTheme('light');
  assert.equal(app.mode, 'light');
  assert.match(app.panel.querySelector('[role="status"]').textContent, /Browser storage is unavailable/);
  await app.section('Preferences');
  await app.chooseTimeZone('Asia/Tokyo');
  await app.reload();
  await app.waitFor(() => app.panel?.querySelector('select'));
  assert.equal(app.mode, 'dark');
  assert.equal(app.panel.querySelector('select').value, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('only Slack can show verified status and the overview links to integration management', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=integrations', slackUnavailable: true });
  await app.waitFor(() => app.panel?.querySelector('[role="alert"]'));
  const status = provider => app.panel.querySelector(`[data-provider="${provider}"] .integration-status`).textContent;
  assert.equal(status('slack'), 'Status unavailable');
  assert.equal(status('gmail'), 'Not configured');
  assert.equal(status('resend'), 'Status unavailable');
  app.allowSlackStatus();
  await app.button('Retry status');
  await app.waitFor(() => status('slack') === 'Verified by test');
  assert.deepEqual(app.calls.filter(call => call.includes('/api/integrations/')), [
    'get /api/integrations/slack', 'get /api/integrations/slack',
  ]);
  const manage = app.panel.querySelector('a[href="/dashboard/integrations"]');
  await act(() => manage.click());
  assert.equal(app.router.state.location.pathname, '/dashboard/integrations');
  await app.waitFor(() => app.container.querySelector('.integrations-page'));
});

test('Security handles logout failure and uses the existing logout API on retry', async t => {
  const app = await mountSettings(t, { path: settingsPath + '?section=security', logoutUnavailable: true });
  await app.waitFor(() => app.panel);
  assert.match(app.panel.textContent, /Signed in as elodie@example.test/);
  assert.ok(!app.panel.textContent.includes('fixture-token'));
  await app.button('Sign out');
  assert.equal(app.router.state.location.pathname, settingsPath);
  assert.match(app.panel.querySelector('[role="alert"]').textContent, /Unable to sign out/);
  app.allowLogout();
  await app.button('Sign out');
  assert.equal(app.router.state.location.pathname, '/login');
  assert.equal(app.panel, null);
  assert.equal(app.calls.filter(call => call === 'post /api/auth/logout').length, 2);
});
