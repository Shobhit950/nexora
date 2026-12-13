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

test('the public demo edits, saves, runs, applies a draft, and resets without API requests', async t => {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost/demo', pretendToBeVisual: true });
  const { document } = window;
  const container = document.getElementById('root');
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { get: () => 1280 }, offsetWidth: { get: () => 800 }, offsetHeight: { get: () => 480 },
  });
  const style = document.createElement('style');
  style.textContent = '.react-flow__pane { z-index: 1; }';
  document.head.append(style);
  window.matchMedia = media => ({ matches: false, media, addEventListener() {}, removeEventListener() {} });
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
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

  await act(() => root.render(createElement(RouterProvider, { router })));
  for (let i = 0; i < 50 && !button('Simulate workflow'); i++) await act(() => pause(35));
  assert.equal(router.state.location.pathname, '/demo');
  assert.match(container.textContent, /Demo Mode/);
  assert.equal(container.querySelector('a.editor-button').getAttribute('href'), '/');
  assert.equal(button('Add Webhook Trigger'), undefined);
  assert.equal(button('Add HTTP Request'), undefined);
  assert.equal(container.querySelectorAll('.react-flow__node').length, 5);

  await click('Simulate workflow');
  await click('Run simulation', container.querySelector('dialog[open]'));
  assert.match(container.textContent, /Simulated results/);
  assert.match(container.textContent, /Succeeded/);

  await click('Add Delay');
  assert.equal(container.querySelectorAll('.react-flow__node').length, 6);
  await click('Save workflow');
  assert.equal(JSON.parse(window.sessionStorage.getItem('nexora.demo.v1.lead-routing')).nodes.length, 6);

  await click('Simulated AI templates');
  await click('Text formattingConvert a sample message to uppercase.', container.querySelector('dialog[open]'));
  assert.equal(container.querySelectorAll('.react-flow__node').length, 2);
  await click('Reset Demo');
  assert.equal(container.querySelectorAll('.react-flow__node').length, 5);
  assert.equal(window.sessionStorage.getItem('nexora.demo.v1.lead-routing'), null);
  assert.deepEqual(calls, []);

  await act(() => router.navigate('/dashboard/workflows'));
  for (let i = 0; i < 30 && router.state.location.pathname !== '/login'; i++) await act(() => pause(20));
  assert.equal(router.state.location.pathname, '/login');
  assert.deepEqual(calls, ['/api/auth/refresh']);
});
