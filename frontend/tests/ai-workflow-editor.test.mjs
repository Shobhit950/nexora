import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { AxiosError } from 'axios';
import react from '@vitejs/plugin-react';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const { WorkflowEditorPage } = await server.ssrLoadModule('/src/pages/WorkflowEditorPage.tsx');
const { api, login, logout } = await server.ssrLoadModule('/src/auth/api.ts');
const { readGeneratedWorkflow } = await server.ssrLoadModule('/src/components/workflow-editor/generatedWorkflow.ts');

const path = '/api/workflows/workflow-id';
const generatePath = '/api/ai/workflows/generate';
const position = (x, y = 0) => ({ x, y });
const saved = {
  id: 'workflow-id', userId: 'owner', name: 'Existing workflow', description: null, status: 'draft',
  nodes: [{ id: 'existing', type: 'manualTrigger', position: position(0), data: {} }], edges: [],
};
const proposal = {
  workflow: {
    name: 'Route sales leads', description: 'Welcome leads and notify the sales team about larger budgets.',
    nodes: [
      { id: 'start', type: 'manualTrigger', position: position(0), data: {} },
      { id: 'lead', type: 'saveLead', position: position(240), data: { namePath: 'name', emailPath: 'email', budgetPath: 'budget' } },
      { id: 'welcome', type: 'sendEmail', position: position(480), data: { recipientPath: 'email', subject: 'Welcome {{name}}', text: 'Hello!' } },
      { id: 'budget', type: 'condition', position: position(720), data: { field: 'budget', operator: 'greaterThan', value: 50000 } },
      { id: 'sales', type: 'sendEmail', position: position(960, -110), data: { recipientMode: 'static', recipientEmail: 'recipient@example.invalid', subject: 'Large lead', text: 'Budget {{budget}}' } },
      { id: 'wait', type: 'delay', position: position(960, 110), data: { durationMs: 1000 } },
    ],
    edges: [
      { id: 'save', source: 'start', target: 'lead' }, { id: 'hello', source: 'lead', target: 'welcome' },
      { id: 'check', source: 'welcome', target: 'budget' },
      { id: 'true-branch', source: 'budget', target: 'sales', sourceHandle: 'true' },
      { id: 'false-branch', source: 'budget', target: 'wait', sourceHandle: 'false' },
    ],
  },
  configurationNeeded: [{ nodeId: 'sales', field: 'recipientEmail', message: 'Replace the placeholder with the recipient email address.' }],
};

const response = (config, data, status = 200) => ({ config, data, status, statusText: '', headers: {} });
const reject = (config, status, data) => { throw new AxiosError('Mock request failed', 'ERR_BAD_RESPONSE', config, undefined, response(config, data, status)); };

async function mountEditor(t, reply = () => proposal) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost:5173', pretendToBeVisual: true });
  const container = window.document.querySelector('main');
  // JSDOM does not lay out the viewport or apply React Flow's layered styles.
  const styles = window.document.createElement('style');
  styles.textContent = '.react-flow__pane { z-index: 1; }';
  window.document.head.append(styles);
  Object.defineProperties(window.HTMLElement.prototype, {
    offsetWidth: { get: () => 800 },
    offsetHeight: { get: () => 480 },
  });
  const observer = class { observe() {} unobserve() {} disconnect() {} };
  window.ResizeObserver = observer;
  window.matchMedia = media => ({ matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const { HTMLDialogElement } = window;
  HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function () { this.removeAttribute('open'); };
  const globals = {
    window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element,
    SVGElement: window.SVGElement, ResizeObserver: observer, getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previousGlobals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const calls = [];
  const previousAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    calls.push(config);
    if (config.url === '/api/auth/login') return response(config, { id: 'owner', email: 'owner@example.test', name: 'Owner', accessToken: 'test-token' });
    if (config.url === '/api/auth/logout') return response(config, {});
    if (config.url === '/api/auth/refresh') return reject(config, 401, { error: 'Unauthorized' });
    if (config.url === path && config.method === 'get') return response(config, saved);
    if (config.url === path && config.method === 'patch') return response(config, { ...saved, ...JSON.parse(config.data) });
    if (config.url === generatePath && config.method === 'post') return response(config, await reply(config));
    assert.fail(`Unexpected API request ${config.method} ${config.url}`);
  };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const router = createMemoryRouter([{
    element: createElement(Outlet, { context: { setHasUnsavedChanges() {}, setEditorFocus() {} } }),
    children: [{ path: '/dashboard/workflows/:id', element: createElement(WorkflowEditorPage) }],
  }], { initialEntries: ['/dashboard/workflows/workflow-id'] });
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
  await login({ email: 'owner@example.test', password: 'test-password' });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const dialog = () => container.querySelector('.editor-ai-dialog');
  const button = (label, surface = container) => [...surface.querySelectorAll('button')]
    .find(element => (element.getAttribute('aria-label') ?? element.textContent.trim()) === label);
  const click = async (label, surface = container) => {
    const element = button(label, surface);
    assert.ok(element, `Button ${label}`);
    await act(() => { element.focus(); element.click(); });
  };
  const editPrompt = value => act(() => {
    const field = dialog().querySelector('textarea');
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const open = () => click('Generate with AI');
  const generate = async (prompt = 'Welcome leads and notify sales about larger budgets.') => {
    await editPrompt(prompt);
    await click('Generate', dialog());
  };
  return {
    container, dialog, button, click, editPrompt, open, generate, calls,
    dispatchCancel: () => act(() => dialog().dispatchEvent(new window.Event('cancel', { cancelable: true }))),
    dirty: () => container.querySelector('.editor-save-state').dataset.dirty === 'true',
    nodeIds: () => [...container.querySelectorAll('.react-flow__node')].map(node => node.dataset.id).sort(),
  };
}

const draftIds = proposal.workflow.nodes.map(node => node.id).sort();
const generationCalls = editor => editor.calls.filter(call => call.url === generatePath);
const workflowWrites = editor => editor.calls.filter(call => call.url.startsWith(path) && call.method !== 'get');

test('opens the AI dialog, validates the prompt limit and closes without changing the canvas', async t => {
  const editor = await mountEditor(t);
  await editor.open();
  assert.ok(editor.dialog().open);
  const textarea = editor.dialog().querySelector('textarea');
  assert.equal(textarea.maxLength, 2000);
  assert.equal(textarea, textarea.ownerDocument.activeElement);
  await editor.generate('   ');
  assert.match(editor.dialog().querySelector('[role="alert"]').textContent, /Describe the workflow/);
  assert.equal(textarea.getAttribute('aria-invalid'), 'true');
  await editor.generate('x'.repeat(2001));
  assert.match(editor.dialog().querySelector('[role="alert"]').textContent, /2,000 characters/);
  assert.equal(generationCalls(editor).length, 0);
  await editor.dispatchCancel();
  assert.equal(editor.dialog(), null);
  assert.equal(textarea.ownerDocument.activeElement, editor.button('Generate with AI'));
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.equal(editor.dirty(), false);
});

test('previews an API draft, then applies and saves it only on explicit actions', async t => {
  const pending = Promise.withResolvers();
  const editor = await mountEditor(t, () => pending.promise);
  await editor.open();
  await editor.generate('  Welcome leads and notify sales.  ');
  assert.ok(editor.button('Generating…', editor.dialog()).disabled);
  assert.match(editor.dialog().querySelector('[role="status"]').textContent, /Generating workflow draft/);
  assert.equal(editor.button('Apply to Editor', editor.dialog()), undefined);
  const [request] = generationCalls(editor);
  assert.equal(request.requiresAuth, true);
  assert.equal(request.headers.get('Authorization'), 'Bearer test-token');
  assert.deepEqual(JSON.parse(request.data), { prompt: 'Welcome leads and notify sales.' });
  await act(async () => pending.resolve(proposal));
  assert.equal(editor.dialog().querySelector('h3').textContent, 'Route sales leads');
  assert.match(editor.dialog().textContent, /Save Lead/);
  assert.match(editor.dialog().textContent, /Condition \(True\).*Send Email \(sales\)/);
  assert.match(editor.dialog().textContent, /Condition \(False\).*Delay/);
  assert.match(editor.dialog().textContent, /Configuration needed.*Replace the placeholder/);
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.deepEqual(workflowWrites(editor), []);

  await editor.click('Apply to Editor', editor.dialog());
  assert.equal(editor.dialog(), null);
  assert.deepEqual(editor.nodeIds(), draftIds);
  assert.equal(editor.dirty(), true);
  assert.equal(editor.container.querySelector('h1').textContent, saved.name);
  const handles = editor.container.querySelectorAll('[data-id="budget"] [data-handleid]');
  assert.deepEqual([...handles].map(handle => handle.dataset.handleid), ['true', 'false']);
  assert.deepEqual(workflowWrites(editor), []);
  await editor.click('Undo');
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.equal(editor.dirty(), false);
  await editor.click('Redo');
  await editor.click('Save workflow');
  const [patch] = workflowWrites(editor);
  assert.equal(patch.method, 'patch');
  assert.deepEqual(JSON.parse(patch.data), { nodes: proposal.workflow.nodes, edges: proposal.workflow.edges });
  assert.equal(editor.dirty(), false);
});

test('applying a draft equal to the saved canvas still requires an explicit save', async t => {
  const workflow = { name: 'Start manually', nodes: saved.nodes, edges: saved.edges };
  const editor = await mountEditor(t, () => ({ workflow, configurationNeeded: [] }));
  await editor.open();
  await editor.generate();
  await editor.click('Apply to Editor', editor.dialog());
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.ok(editor.dirty());
  assert.deepEqual(workflowWrites(editor), []);
  await editor.click('Save workflow');
  assert.equal(editor.dirty(), false);
});

test('requires confirmation to replace unsaved edits and preserves them on cancel or undo', async t => {
  const editor = await mountEditor(t);
  await editor.click('Add Delay');
  const original = editor.nodeIds();
  assert.equal(original.length, 2);
  assert.ok(editor.dirty());
  await editor.open();
  await editor.generate();
  await editor.click('Apply to Editor', editor.dialog());
  assert.match(editor.dialog().querySelector('[role="alert"]').textContent, /replaces your unsaved canvas changes/);
  assert.deepEqual(editor.nodeIds(), original);
  await editor.click('Back to preview', editor.dialog());
  await editor.click('Cancel', editor.dialog());
  assert.deepEqual(editor.nodeIds(), original);
  assert.ok(editor.dirty());

  await editor.open();
  await editor.generate();
  await editor.click('Apply to Editor', editor.dialog());
  await editor.click('Replace canvas', editor.dialog());
  assert.deepEqual(editor.nodeIds(), draftIds);
  await editor.click('Undo');
  assert.deepEqual(editor.nodeIds(), original);
  assert.deepEqual(workflowWrites(editor), []);
});

test('cancels an in-flight request and discards a late draft when closing', async t => {
  const pending = Promise.withResolvers();
  const editor = await mountEditor(t, () => pending.promise);
  await editor.open();
  await editor.generate('x'.repeat(2000));
  const [request] = generationCalls(editor);
  assert.equal(request.signal.aborted, false);
  await editor.click('Close AI generator', editor.dialog());
  assert.equal(request.signal.aborted, true);
  await act(async () => pending.resolve(proposal));
  await editor.open();
  assert.equal(editor.button('Apply to Editor', editor.dialog()), undefined);
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.deepEqual(workflowWrites(editor), []);
});

test('shows safe messages for auth, unsupported requests, rate limits, provider and network errors', async t => {
  let failure;
  const editor = await mountEditor(t, config => failure(config));
  await editor.open();
  for (const [reply, message] of [
    [config => reject(config, 422, { error: 'Scheduled triggers are unavailable.' }), /Scheduled triggers are unavailable/],
    [config => reject(config, 429), /Too many generation requests/],
    [config => reject(config, 502, { error: 'private upstream error' }), /AI provider could not generate/],
    [config => reject(config, 504), /AI provider timed out/],
    [config => { throw new AxiosError('private network error', 'ERR_NETWORK', config); }, /Check your connection/],
    [config => { throw new AxiosError('client timeout', 'ECONNABORTED', config); }, /generation request timed out/],
    [config => reject(config, 401), /session expired/],
  ]) {
    failure = reply;
    await editor.generate();
    const alert = editor.dialog().querySelector('[role="alert"]').textContent;
    assert.match(alert, message);
    assert.doesNotMatch(alert, /private/);
    assert.equal(editor.button('Apply to Editor', editor.dialog()), undefined);
  }
  assert.equal(editor.calls.filter(call => call.url === '/api/auth/refresh').length, 1);
  assert.deepEqual(editor.nodeIds(), ['existing']);
  assert.deepEqual(workflowWrites(editor), []);
});

test('rejects incomplete graph responses before they can be applied', async t => {
  const incomplete = structuredClone(proposal);
  incomplete.workflow.nodes.find(node => node.id === 'budget').data = { field: 'budget', operator: 'greaterThan' };
  assert.equal(readGeneratedWorkflow(incomplete), undefined);
  const badEdge = structuredClone(proposal);
  badEdge.workflow.edges.find(edge => edge.id === 'false-branch').sourceHandle = 'wrong';
  assert.equal(readGeneratedWorkflow(badEdge), undefined);
  const editor = await mountEditor(t, () => incomplete);
  await editor.open();
  await editor.generate();
  assert.match(editor.dialog().querySelector('[role="alert"]').textContent, /invalid or incomplete draft/);
  assert.equal(editor.button('Apply to Editor', editor.dialog()), undefined);
  assert.deepEqual(editor.nodeIds(), ['existing']);
});
