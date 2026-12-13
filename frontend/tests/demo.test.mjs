import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { createViteTestServer } from './helpers/vite.mjs';

const server = await createViteTestServer();
const { api } = await server.ssrLoadModule('/src/auth/api.ts');
const { browserRoutes } = await server.ssrLoadModule('/src/routes/appRoutes.ts');
const { demoAnalytics, demoStorageKey, resetDemoState } = await server.ssrLoadModule('/src/demo/demoData.ts');
const { demoTemplates, demoInput, simulateDemo } = await server.ssrLoadModule('/src/services/demoWorkflow.ts');

test('the demo runs the selected budget branch with simulated output only', () => {
  const lead = demoTemplates[0];
  for (const budget of [75000, 50000, 20000]) {
    const input = { ...JSON.parse(demoInput), budget };
    const report = simulateDemo(lead, lead.graph, input);
    assert.equal(report.status, 'success');
    assert.equal(report.executionId, undefined);
    assert.equal(report.nodes[1].output.saveLead.status, 'simulated');
    assert.equal(report.nodes[2].conditionDecision.branch, budget > 50000 ? 'true' : 'false');
    assert.equal(report.nodes.at(-1).nodeType, budget > 50000 ? 'sendSlack' : 'delay');
    if (budget > 50000) assert.match(report.output.slackPreview, /Jordan Lee.*75000/);
    assert.equal(input.saveLead, undefined);
  }
  const text = demoTemplates[1];
  assert.deepEqual(simulateDemo(text, text.graph, { text: 'demo' }).output, { text: 'DEMO' });
});

test('the complete demo workspace stays local through workflows, execution history, analytics, integrations and reset', async t => {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost/demo', pretendToBeVisual: true });
  const { document } = window;
  const container = document.getElementById('root');
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { get: () => 1280 }, clientHeight: { get: () => 480 }, offsetWidth: { get: () => 800 }, offsetHeight: { get: () => 480 },
  });
  const style = document.createElement('style');
  style.textContent = '.react-flow__pane { z-index: 1; }';
  document.head.append(style);
  window.matchMedia = media => ({ matches: false, media, addEventListener() {}, removeEventListener() {} });
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.HTMLCanvasElement.prototype.getContext = function () {
    const gradient = () => ({ addColorStop() {} });
    return new Proxy({ canvas: this, measureText: text => ({ width: String(text).length * 8 }),
      createLinearGradient: gradient, createRadialGradient: gradient }, {
      get(target, prop) { return Reflect.get(target, prop) ?? (() => {}); },
    });
  };
  const observer = class { observe() {} unobserve() {} disconnect() {} };
  const globals = {
    window, document, HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement,
    ResizeObserver: observer, HTMLDetailsElement: window.HTMLDetailsElement, sessionStorage: window.sessionStorage,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const adapter = api.defaults.adapter;
  const calls = [];
  api.defaults.adapter = async config => { calls.push(config.url); throw new Error('Backend offline'); };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const router = createMemoryRouter(browserRoutes, { initialEntries: ['/demo'] });
  t.after(async () => {
    await act(() => root.unmount());
    router.dispose();
    api.defaults.adapter = adapter;
    window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const button = (label, scope = container) => [...scope.querySelectorAll('button')]
    .find(element => (element.getAttribute('aria-label') ?? element.textContent.trim()) === label);
  async function click(label, scope = container) {
    const element = button(label, scope);
    assert.ok(element && !element.disabled, 'Enabled button: ' + label);
    await act(() => element.click());
  }

  const saved = () => JSON.parse(window.sessionStorage.getItem(demoStorageKey));
  async function waitFor(check, label) {
    for (let i = 0; i < 75; i++) {
      if (check()) return;
      await act(() => pause(30));
    }
    assert.fail('Expected ' + label);
  }
  async function link(label) {
    const item = [...container.querySelectorAll('a')].find(a => a.textContent.trim() === label);
    assert.ok(item, 'Link: ' + label);
    await act(() => item.click());
  }
  const heading = text => [...container.querySelectorAll('h1')].some(h => h.textContent === text);
  const headingWait = text => waitFor(() => heading(text), text);
  function updateField(input, value) {
    return act(() => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }

  await act(() => root.render(createElement(RouterProvider, { router })));
  await waitFor(() => container.textContent.includes('AI-powered lead automation'), 'initial sample workflows');
  assert.equal(router.state.location.pathname, '/demo');
  assert.match(container.textContent, /Demo Mode/);
  assert.equal(saved().workflows.length, 5);
  const before = demoAnalytics(saved().runs, '7d').metrics.total;

  await click('Create workflow');
  await updateField(container.querySelector('dialog[open] input[name=workflowName]'), 'Recruiting test flow');
  await click('Create workflow', container.querySelector('dialog[open]'));
  await waitFor(() => saved().workflows.some(w => w.name === 'Recruiting test flow'), 'local workflow creation');
  await waitFor(() => [...container.querySelectorAll('a')].some(a => a.textContent === 'Recruiting test flow'), 'new workflow card');
  await link('Recruiting test flow');
  await headingWait('Recruiting test flow');
  assert.equal(button('Add HTTP Request'), undefined);
  await click('Add Manual Trigger');
  await click('Save workflow');
  await waitFor(() => saved().workflows.find(w => w.name === 'Recruiting test flow')?.nodes.length === 1, 'saved graph');

  await link('My Workflows');
  await headingWait('My Workflows');
  await waitFor(() => [...container.querySelectorAll('a')].some(a => a.textContent === 'Recruiting test flow'), 'reopen workflow link');
  await link('Recruiting test flow');
  await headingWait('Recruiting test flow');
  assert.equal(container.querySelectorAll('.react-flow__node').length, 1);
  await click('Simulated AI templates');
  await click('Lead qualificationCapture a lead and route budgets above 50,000 to Slack.', container.querySelector('dialog[open]'));
  assert.equal(container.querySelectorAll('.react-flow__node').length, 5);
  await click('Simulate workflow');
  await click('Run simulation', container.querySelector('dialog[open]'));
  assert.match(container.textContent, /Simulated results/);
  await waitFor(() => saved().runs[0].workflowNameSnapshot === 'Recruiting test flow', 'simulation history');
  assert.equal(demoAnalytics(saved().runs, '7d').metrics.total, before + 1);

  await link('Execution History');
  await headingWait('Execution History');
  await waitFor(() => [...container.querySelectorAll('.history-run-link')].some(a => a.textContent.trim() === 'Recruiting test flow'), 'recorded history row');
  await link('Recruiting test flow');
  await headingWait('Recruiting test flow');
  assert.match(container.textContent, /Simulated input/);
  assert.match(container.textContent, /Condition evaluated to true/);

  await link('Analytics');
  await headingWait('Analytics');
  assert.match(container.textContent, /Total executions/);
  await link('Integrations');
  await headingWait('Integrations');
  await click('Simulate test message');
  assert.match(container.textContent, /Simulated test passed/);
  await click('Update connection');
  assert.equal(container.querySelector('dialog[open] input'), null);
  await click('Cancel', container.querySelector('dialog[open]'));

  await link('Settings');
  await headingWait('Settings');
  await link('Appearance');
  await act(() => container.querySelector('input[value="light"]').click());
  assert.equal(document.documentElement.dataset.theme, 'light');
  await link('Preferences');
  const zone = container.querySelector('select#settings-timezone');
  await act(() => { zone.value = 'Asia/Tokyo'; zone.dispatchEvent(new window.Event('change', { bubbles: true })); });
  assert.ok([...Array(window.localStorage.length)].map((_, i) => window.localStorage.key(i))
    .some(key => window.localStorage.getItem(key) === 'Asia/Tokyo'));
  await click('Reset Demo');
  await headingWait('My Workflows');
  assert.equal(saved().workflows.length, 5);
  assert.equal(saved().runs.length, resetDemoState().runs.length);
  assert.equal(saved().slack.state, 'configured');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.deepEqual(calls, []);

  await act(() => router.navigate('/dashboard/workflows'));
  for (let i = 0; i < 30 && router.state.location.pathname !== '/login'; i++) await act(() => pause(20));
  assert.equal(router.state.location.pathname, '/login');
  assert.deepEqual(calls, ['/api/auth/refresh']);
});
