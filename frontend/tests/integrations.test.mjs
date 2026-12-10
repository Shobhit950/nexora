import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import react from '@vitejs/plugin-react';
import { AxiosError } from 'axios';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const { appRoutes } = await server.ssrLoadModule('/src/routes/appRoutes.ts');
const { AuthProvider } = await server.ssrLoadModule('/src/auth/AuthProvider.tsx');
const { api, logout } = await server.ssrLoadModule('/src/auth/api.ts');
const { IntegrationStatusBadge } = await server.ssrLoadModule('/src/components/integrations/IntegrationStatusBadge.tsx');

const integrationsPath = '/dashboard/integrations';
const workflowsPath = '/dashboard/workflows';
const sampleUser = { id: 'owner', email: 'owner@example.test', name: 'Owner' };

async function mountApp(t, { path = integrationsPath, signedIn = true } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost:5173', pretendToBeVisual: true });
  window.matchMedia = media => ({
    matches: media === '(prefers-reduced-motion)', media,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  window.scrollTo = () => {};
  const globals = { window, document: window.document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previousGlobals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);

  const calls = [];
  const previousAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    calls.push(`${config.method} ${config.url}`);
    const respond = (data, status = 200) => ({ data, config, status, statusText: '', headers: {} });
    if (config.url === '/api/auth/refresh') {
      if (signedIn) return respond({ accessToken: 'test-session' });
      throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, undefined, respond({}, 401));
    }
    if (config.url === '/api/auth/me') return respond(sampleUser);
    if (config.url === '/api/auth/logout') return respond({});
    if (config.url === '/api/workflows' && config.method === 'get') {
      return respond({ items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } });
    }
    assert.fail(`Unexpected request ${config.method} ${config.url}`);
  };

  const container = window.document.getElementById('root');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  t.after(async () => {
    await act(() => root.unmount());
    router.dispose();
    await logout();
    api.defaults.adapter = previousAdapter;
    window.close();
    for (const [key, descriptor] of Object.entries(previousGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  await act(() => root.render(createElement(AuthProvider, null, createElement(RouterProvider, { router }))));
  return {
    calls, container, router,
    async heading(text) {
      const read = () => [...container.querySelectorAll('h1')].some(heading => heading.textContent === text);
      const deadline = Date.now() + 4000;
      while (!read() && Date.now() < deadline) await act(() => setTimeout(20));
      assert.ok(read(), `Expected page heading ${text}`);
    },
  };
}

test('the Integrations deep link redirects signed-out visitors to login', async t => {
  const { container, router } = await mountApp(t, { signedIn: false });
  assert.equal(router.state.location.pathname, '/login');
  assert.ok(container.querySelector('form'));
  assert.equal(container.querySelector('.integrations-page'), null);
});

test('the dashboard sidebar opens Integrations and the workflow link returns to My Workflows', async t => {
  const app = await mountApp(t, { path: workflowsPath });
  await app.heading('My Workflows');

  const sidebarLink = app.container.querySelector('aside a[aria-label="Integrations"]');
  assert.equal(sidebarLink.getAttribute('href'), integrationsPath);
  await act(() => sidebarLink.click());
  await app.heading('Integrations');
  assert.equal(app.router.state.location.pathname, integrationsPath);
  assert.equal(sidebarLink.getAttribute('aria-current'), 'page');
  assert.equal(document.title, 'Integrations | Nexora');

  await act(() => app.container.querySelector('main a[href="/dashboard/workflows"]').click());
  await app.heading('My Workflows');
  assert.equal(app.router.state.location.pathname, workflowsPath);
  assert.equal(sidebarLink.hasAttribute('aria-current'), false);
});

test('provider cards report unverified states and disclose guidance without connection requests', async t => {
  const app = await mountApp(t);
  await app.heading('Integrations');
  const cards = [...app.container.querySelectorAll('main article')];
  assert.deepEqual(cards.map(card => card.querySelector('h3').textContent), ['Slack', 'Gmail', 'Resend']);
  assert.deepEqual(cards.map(card => card.querySelector('.integration-status').textContent), [
    'Not configured', 'Not configured', 'Status unavailable',
  ]);
  assert.deepEqual(cards.map(card => card.querySelector('.integration-availability').textContent), [
    'Setup unavailable', 'Setup unavailable', 'Server-managed',
  ]);
  assert.equal(app.container.querySelector('main article :is(a, button, input, form)'), null);

  const requestsBefore = [...app.calls];
  const guidance = [/incoming webhooks.*channel/, /Google OAuth.*permission/, /sending key.*test mode/i];
  for (const [index, card] of cards.entries()) {
    const details = card.querySelector('details');
    const summary = details.querySelector('summary');
    assert.equal(details.open, false);
    await act(() => summary.click());
    assert.equal(details.open, true);
    assert.match(details.querySelector('p').textContent, guidance[index]);
    await act(() => summary.click());
    assert.equal(details.open, false);
  }
  assert.deepEqual(app.calls, requestsBefore);
});

test('the status badge renders distinct labels for all connection states', () => {
  const fixtures = [
    [{ source: 'unverified', state: 'not-configured' }, 'Not configured'],
    [{ source: 'backend', state: 'connected' }, 'Connected'],
    [{ source: 'backend', state: 'needs-attention' }, 'Needs attention'],
    [{ source: 'unverified', state: 'unavailable' }, 'Status unavailable'],
  ];
  for (const [status, label] of fixtures) {
    const markup = renderToStaticMarkup(createElement(IntegrationStatusBadge, { status }));
    assert.ok(markup.includes(`data-status="${status.state}"`));
    assert.ok(markup.includes(`${label}</span>`));
  }
});
