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
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const { WorkflowEditorPage } = await server.ssrLoadModule('/src/pages/WorkflowEditorPage.tsx');
const { api, login, logout } = await server.ssrLoadModule('/src/auth/api.ts');
const { readGeneratedWorkflow } = await server.ssrLoadModule('/src/components/workflow-editor/generatedWorkflow.ts');
const { layoutGeneratedGraph } = await server.ssrLoadModule('/src/components/workflow-editor/generatedLayout.ts');
const { graphDraft, hydrateGraph, prepareGraph } = await server.ssrLoadModule('/src/components/workflow-editor/graph.ts');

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

async function mountEditor(t, reply = () => proposal, savedWorkflow = saved, scheduleReply) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost:5173', pretendToBeVisual: true });
  const container = window.document.querySelector('main');
  // JSDOM does not lay out the viewport or apply React Flow's layered styles.
  const styles = window.document.createElement('style');
  styles.textContent = '.react-flow__pane { z-index: 1; }';
  window.document.head.append(styles);
  let editorWidth = 1220;
  let measureEditor;
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { get() { return this.classList.contains('workflow-editor') ? editorWidth : 800; } },
    offsetWidth: { get: () => 800 },
    offsetHeight: { get: () => 480 },
  });
  const observer = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { if (element.classList.contains('workflow-editor')) measureEditor = this.callback; }
    unobserve() {}
    disconnect() {}
  };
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
    if (config.url === path && config.method === 'get') return response(config, savedWorkflow);
    if (config.url === path && config.method === 'patch') {
      const { disableSchedule, ...patch } = JSON.parse(config.data);
      const updatedAt = savedWorkflow.updatedAt ? new Date(Date.parse(savedWorkflow.updatedAt) + 1).toISOString() : undefined;
      return response(config, { ...savedWorkflow, ...patch, updatedAt, ...(disableSchedule && { status: 'inactive' }) });
    }
    if (config.url === path + '/schedule' && scheduleReply) return response(config, await scheduleReply(config, calls));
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
    selectNode: id => act(() => container.querySelector(`.react-flow__node[data-id="${id}"]`).click()),
    resize: width => act(() => { editorWidth = width; measureEditor(); }),
  };
}

const draftIds = proposal.workflow.nodes.map(node => node.id).sort();
const generationCalls = editor => editor.calls.filter(call => call.url === generatePath);
const workflowWrites = editor => editor.calls.filter(call => call.url.startsWith(path) && call.method !== 'get');

test('an AI schedule save disables existing activation and only the explicit backend response enables it', async t => {
  const data = { mode: 'weekly', time: '09:00', timezone: 'Asia/Kolkata', weekday: 'monday' };
  const scheduled = { id: 'scheduled', type: 'scheduleTrigger', position: position(0), data };
  const draft = {
    workflow: { name: 'Monday report', nodes: [scheduled], edges: [] },
    configurationNeeded: [{ nodeId: 'scheduled', field: 'schedule', message: 'Review, save and enable the schedule.' }],
  };
  const workflowVersion = '2026-12-11T09:00:00.000Z';
  const updatedVersion = '2026-12-11T09:00:00.001Z';
  const existing = { ...saved, updatedAt: workflowVersion, status: 'active', nodes: [{ ...scheduled, id: 'existing' }] };
  const nextRunAt = '2026-12-14T03:30:00.000Z';
  const lastRunAt = '2026-12-07T03:30:00.000Z';
  const disabled = { scheduleId: 'schedule-id', state: 'disabled', activationEnabled: false,
    enabled: false, reason: null, timezone: 'Asia/Kolkata', nextRunAt: null, lastRunAt, workflowStatus: 'inactive' };
  const enabled = { ...disabled, state: 'enabled', activationEnabled: true, enabled: true, nextRunAt, workflowStatus: 'active' };
  const pending = Promise.withResolvers();
  const editor = await mountEditor(t, () => draft, existing, (request, all) => {
    if (request.method === 'get') return all.some(call => call.method === 'patch') ? disabled : enabled;
    const body = JSON.parse(request.data);
    if (!body.enabled) return disabled;
    assert.deepEqual(body, { enabled: true, workflowVersion: updatedVersion });
    return pending.promise;
  });

  await editor.open();
  await editor.generate('Run a report every Monday at 9 AM in Asia/Kolkata.');
  await editor.click('Apply to Editor', editor.dialog());
  assert.deepEqual(workflowWrites(editor), []);
  await editor.selectNode('scheduled');
  assert.ok(editor.button('Scheduled runs only').disabled);
  await editor.click('Save workflow');
  const [write] = workflowWrites(editor);
  assert.equal(write.method, 'patch');
  assert.deepEqual(JSON.parse(write.data), { nodes: [scheduled], edges: [], disableSchedule: true });
  assert.equal(editor.container.querySelector('.editor-schedule-status [role="status"]').textContent, 'Disabled');
  assert.equal(editor.container.querySelector('.editor-schedule-status time').dateTime, lastRunAt);
  await editor.click('Enable schedule');
  assert.ok(editor.button('Updating…').disabled);
  assert.equal(editor.container.querySelector('.editor-schedule-status [role="status"]').textContent, 'Disabled');
  await act(async () => pending.resolve(enabled));
  assert.equal(editor.container.querySelector('.editor-schedule-status [role="status"]').textContent, 'Enabled');
  assert.equal(editor.container.querySelector('.editor-schedule-status time').dateTime, nextRunAt);
  await editor.click('Disable schedule');
  assert.equal(editor.container.querySelector('.editor-schedule-status [role="status"]').textContent, 'Disabled');
  assert.equal(editor.container.querySelector('.editor-schedule-status time').dateTime, lastRunAt);
});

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
  const persisted = JSON.parse(patch.data);
  assert.deepEqual(persisted.edges, proposal.workflow.edges);
  assert.deepEqual(persisted.nodes.map(({ position: _, ...node }) => node),
    proposal.workflow.nodes.map(({ position: _, ...node }) => node));
  const positions = new Map(persisted.nodes.map(node => [node.id, node.position]));
  assert.ok(positions.get('lead').x - positions.get('start').x >= 250);
  assert.ok(positions.get('sales').y < positions.get('budget').y);
  assert.ok(positions.get('wait').y > positions.get('budget').y);
  assert.deepEqual(persisted, prepareGraph(graphDraft(layoutGeneratedGraph(readGeneratedWorkflow(proposal).graph))).graph);
  assert.equal(editor.dirty(), false);
});

test('lays out a generated two-node chain with space between cards', () => {
  const workflow = {
    name: saved.name, nodes: [
      { ...saved.nodes[0], position: position(197, 38) },
      { id: 'stop', type: 'delay', position: position(198, 39), data: { durationMs: 10 } },
    ], edges: [{ id: 'first', source: 'existing', target: 'stop' }],
  };
  const graph = readGeneratedWorkflow({ workflow, configurationNeeded: [] }).graph;
  const next = layoutGeneratedGraph(graph);
  assert.deepEqual(prepareGraph(graphDraft(graph)).graph, { nodes: workflow.nodes, edges: workflow.edges });
  assert.equal(next.edges, graph.edges);
  assert.equal(next.nodes[1].position.y, next.nodes[0].position.y);
  assert.ok(next.nodes[1].position.x - next.nodes[0].position.x >= 250);
  assert.equal(next.nodes[1].data, graph.nodes[1].data);

  const manual = hydrateGraph(workflow);
  manual.nodes[1] = { ...manual.nodes[1], position: position(400, 210) };
  assert.deepEqual(graphDraft(manual).nodes[1].position, position(400, 210));
  assert.deepEqual(graphDraft(graph).nodes[1].position, position(198, 39));
});

test('places True Delay above False Delay regardless of edge order', () => {
  const { workflow } = structuredClone(proposal);
  workflow.nodes = [
    ...workflow.nodes.filter(node => !['welcome', 'sales', 'wait'].includes(node.id)),
    { id: 'true-delay', type: 'delay', position: position(0), data: { durationMs: 200 } },
    { id: 'false-delay', type: 'delay', position: position(0), data: { durationMs: 500 } },
  ];
  workflow.edges = [
    workflow.edges[0], { id: 'check', source: 'lead', target: 'budget' },
    { id: 'false-branch', source: 'budget', target: 'false-delay', sourceHandle: 'false' },
    { id: 'true-branch', source: 'budget', target: 'true-delay', sourceHandle: 'true' },
  ];
  const graph = layoutGeneratedGraph(readGeneratedWorkflow({ workflow, configurationNeeded: [] }).graph);
  const positions = new Map(graph.nodes.map(node => [node.id, node.position]));
  const yes = positions.get('true-delay');
  const no = positions.get('false-delay');
  assert.equal(yes.x, no.x);
  assert.ok(no.y - yes.y >= 120);
  assert.ok(positions.get('budget').y > yes.y && positions.get('budget').y < no.y);
  assert.deepEqual(graphDraft(graph).edges, workflow.edges);
});

test('assigns separate lanes to nested branches in a twenty-node draft', () => {
  const nodes = Array.from({ length: 20 }, (_, index) => ({
    id: 'n' + index, position: position(0),
    ...(index === 0 ? { type: 'manualTrigger', data: {} }
      : index < 10 ? { type: 'condition', data: { field: 'test', operator: 'exists' } }
        : { type: 'delay', data: { durationMs: 50 } }),
  }));
  const edges = nodes.slice(1).map((node, offset) => {
    const index = offset + 1;
    const source = nodes[Math.floor(index / 2)];
    return { id: 'e' + index, source: source.id, target: node.id,
      ...(source.type === 'condition' && { sourceHandle: index % 2 === 0 ? 'true' : 'false' }) };
  });
  const workflow = { name: 'Nested conditions', nodes, edges };
  const graph = readGeneratedWorkflow({ workflow, configurationNeeded: [] }).graph;
  const arranged = layoutGeneratedGraph(graph);
  const locations = new Map(arranged.nodes.map(node => [node.id, node.position]));
  for (const { source, target } of edges) assert.ok(locations.get(target).x - locations.get(source).x >= 250);
  for (const [index, node] of arranged.nodes.entries()) {
    for (const other of arranged.nodes.slice(index + 1)) {
      assert.ok(Math.abs(node.position.x - other.position.x) >= 190 || Math.abs(node.position.y - other.position.y) >= 80);
    }
  }
  assert.deepEqual(graphDraft(arranged).edges, edges);
  assert.deepEqual(layoutGeneratedGraph({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() })
    .nodes.map(node => node.position), [...arranged.nodes].reverse().map(node => node.position));
});

test('moves the palette and inspector to drawers as available width shrinks', async t => {
  const editor = await mountEditor(t);
  const palette = () => editor.container.querySelector('#editor-node-palette');
  const inspector = () => editor.container.querySelector('#editor-inspector');
  assert.equal(palette().tagName, 'ASIDE');
  assert.equal(inspector().tagName, 'ASIDE');
  await editor.resize(1000);
  assert.equal(palette().tagName, 'DIALOG');
  assert.equal(inspector().tagName, 'ASIDE');
  await editor.resize(800);
  assert.equal(inspector().tagName, 'DIALOG');
  await editor.click('Show inspector');
  assert.ok(inspector().open);
  await editor.click('Execution Results', inspector());
  assert.equal(inspector().querySelector('[role="tab"][aria-selected="true"]').textContent, 'Execution Results');
  await editor.click('Node Settings', inspector());
  assert.equal(inspector().querySelector('[role="tab"][aria-selected="true"]').textContent, 'Node Settings');
});

test('keeps saved manual positions on open, resize and undoing a generated layout', async t => {
  const workflow = { ...saved, nodes: [{ ...saved.nodes[0], position: position(155, 236) }] };
  const editor = await mountEditor(t, () => proposal, workflow);
  const transform = () => editor.container.querySelector('.react-flow__node[data-id="existing"]').style.transform;
  assert.equal(transform(), 'translate(155px,236px)');
  await editor.resize(954);
  assert.equal(transform(), 'translate(155px,236px)');
  await editor.open();
  await editor.generate();
  await editor.click('Apply to Editor', editor.dialog());
  await editor.click('Undo');
  assert.equal(transform(), 'translate(155px,236px)');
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
