import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import react from '@vitejs/plugin-react';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  plugins: [react()],
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const folder = '/src/components/workflow-editor/';
const { createNode, describeInvalidWorkflowFields, graphDraft, graphSignature, hydrateGraph, nodeCatalog, prepareGraph } = await server.ssrLoadModule(folder + 'graph.ts');
const { emailSettingsErrors } = await server.ssrLoadModule(folder + 'sendEmailDraft.ts');
const { graphHistoryReducer } = await server.ssrLoadModule(folder + 'useGraphHistory.ts');
const { NodeInspector } = await server.ssrLoadModule(folder + 'WorkflowPanels.tsx');
const { InspectorTabs } = await server.ssrLoadModule(folder + 'EditorDock.tsx');
const { tallyReceiverUrl, tallySettingsError } = await server.ssrLoadModule(folder + 'tallyWebhookDraft.ts');
const { api } = await server.ssrLoadModule('/src/auth/api.ts');

const data = { recipientPath: 'contact.email', subject: 'Hi {{contact.name}}', text: 'Lead {{saveLead.id}}\nThanks!' };

function emailGraph() {
  const trigger = createNode('manualTrigger', { x: 0, y: 0 });
  const send = createNode('sendEmail', { x: 200, y: 0 });
  return { nodes: [trigger, { ...send, data }], edges: [{ id: 'send', source: trigger.id, target: send.id }] };
}

test('Condition settings identify invalid operators and quoted numeric thresholds before save', () => {
  const trigger = createNode('manualTrigger', { x: 0, y: 0 });
  const condition = createNode('condition', { x: 200, y: 0 });
  const graph = { nodes: [trigger, condition], edges: [{ id: 'condition', source: trigger.id, target: condition.id }] };
  condition.data.json = JSON.stringify({ field: 'budget', operator: 'greaterThan', value: '50000' });
  assert.match(prepareGraph(graphDraft(graph)).error, /JSON number.*without quotes/i);
  condition.data.json = JSON.stringify({ field: 'budget', operator: '>', value: 50000 });
  assert.match(prepareGraph(graphDraft(graph)).error, /supported operator/);
  condition.data.json = JSON.stringify({ field: 'budget', operator: 'greaterThan', value: 50000 });
  const saved = prepareGraph(graphDraft(graph)).graph;
  assert.equal(saved.nodes[1].data.value, 50000);
  assert.equal(describeInvalidWorkflowFields(['nodes.1.data.value'], saved.nodes),
    'Check the comparison value on Condition (Node 2).');
});
test('Send Slack Message settings serialize as text without connection credentials', () => {
  const trigger = createNode('manualTrigger', { x: 0, y: 0 });
  const slack = createNode('sendSlack', { x: 200, y: 0 });
  const graph = { nodes: [trigger, slack], edges: [{ id: 'post', source: trigger.id, target: slack.id }] };
  assert.equal(nodeCatalog.sendSlack.label, 'Send Slack Message');
  assert.match(prepareGraph(graphDraft(graph)).error, /Slack message/);
  slack.data.text = 'New lead {{customer.name}}';
  const saved = prepareGraph(graphDraft(graph)).graph;
  assert.deepEqual(saved.nodes[1].data, { text: 'New lead {{customer.name}}' });
  assert.deepEqual(prepareGraph(graphDraft(hydrateGraph(saved))).graph, saved);
  slack.data.text = 'https://hooks.slack.com/services/T00000000/B00000000/mock_only_webhook_token';
  assert.match(prepareGraph(graphDraft(graph)).error, /credentials/i);
});

test('Schedule Trigger round-trips interval, daily and weekly settings without activation state', () => {
  const trigger = createNode('scheduleTrigger', { x: 0, y: 0 });
  for (const [data, config] of [
    [{ mode: 'interval', unit: 'hours', every: '02' }, { mode: 'interval', every: 2, unit: 'hours' }],
    [{ mode: 'daily', time: '00:00', timezone: 'America/New_York' }, { mode: 'daily', time: '00:00', timezone: 'America/New_York' }],
    [{ mode: 'weekly', time: '09:00', timezone: 'Asia/Kolkata', weekday: 'monday' },
      { mode: 'weekly', time: '09:00', timezone: 'Asia/Kolkata', weekday: 'monday' }],
  ]) {
    const graph = { nodes: [{ ...trigger, data }], edges: [] };
    const saved = prepareGraph(graphDraft(graph)).graph;
    assert.deepEqual(saved.nodes[0].data, config);
    assert.deepEqual(prepareGraph(graphDraft(hydrateGraph(saved))).graph, saved);
    assert.equal(graphSignature(graphDraft(hydrateGraph(saved))), graphSignature(graphDraft(graph)));
  }
});

test('the editor blocks invalid schedules, mixed triggers and disconnected scheduled graphs', () => {
  const trigger = createNode('scheduleTrigger', { x: 0, y: 0 });
  for (const [data, pattern] of [
    [{ mode: 'interval', unit: 'hours', every: '0' }, /whole number/],
    [{ mode: 'interval', unit: 'hours', every: '169' }, /168/],
    [{ mode: 'interval', unit: 'seconds', every: '7' }, /minutes or hours/],
    [{ mode: 'daily', time: '24:00', timezone: 'UTC' }, /HH:mm/],
    [{ mode: 'daily', time: '09:00', timezone: '+05:30' }, /IANA timezone/],
    [{ mode: 'weekly', time: '09:00', timezone: 'UTC', weekday: 'someday' }, /weekday/],
  ]) {
    const graph = { nodes: [{ ...trigger, data }], edges: [] };
    assert.match(prepareGraph(graphDraft(graph)).error, pattern);
  }
  for (const [kind, pattern] of [['manualTrigger', /one trigger/], ['webhookTrigger', /one trigger/], ['delay', /Connect every node/]]) {
    const graph = { nodes: [trigger, createNode(kind, { x: 200, y: 0 })], edges: [] };
    assert.match(prepareGraph(graphDraft(graph)).error, pattern);
  }
});

test('Send Email palette node validates settings and round-trips through saved workflow JSON', () => {
  assert.equal(nodeCatalog.sendEmail.label, 'Send Email');
  assert.equal(createNode('sendEmail', { x: 0, y: 0 }).data.recipientPath, 'email');
  assert.deepEqual(emailSettingsErrors(data), {});
  for (const invalid of [
    { recipientPath: 'constructor.email' }, { recipientPath: 'record.api_key' },
    { subject: 'Hi\r\nBcc: unapproved@example.test' }, { subject: '' },
    { text: '{{contact.name()}}' }, { text: '{{{contact.name}}}' },
    { text: '{{contact.name}}'.repeat(17) }, { text: 'x'.repeat(5_001) },
  ]) {
    const [field] = Object.keys(invalid);
    assert.ok(emailSettingsErrors({ ...data, ...invalid })[field]);
    const graph = emailGraph();
    graph.nodes[1].data = { ...data, ...invalid };
    assert.match(prepareGraph(graphDraft(graph)).error, /^Send Email\./);
  }
  const graph = emailGraph();
  const signature = graphSignature(graphDraft(graph));
  const saved = prepareGraph(graphDraft(graph)).graph;
  const reordered = { text: data.text, subject: data.subject, recipientPath: data.recipientPath };
  saved.nodes[1].data = reordered;
  const reloaded = hydrateGraph(saved);
  assert.deepEqual(reloaded.nodes[1].data, data);
  assert.equal(graphSignature(graphDraft(reloaded)), signature);
});

test('grouped Send Email settings edits undo and redo together', () => {
  const graph = emailGraph();
  let state = { present: { graph, signature: graphSignature(graphDraft(graph)) }, past: [], future: [], group: null };
  for (const subject of ['New', 'New subject']) {
    state = graphHistoryReducer(state, {
      type: 'change', options: { group: 'send-email-subject' },
      update: current => ({
        ...current, nodes: current.nodes.map(node => node.type === 'sendEmail'
          ? { ...node, data: { ...node.data, subject } } : node),
      }),
    });
  }
  state = graphHistoryReducer(state, { type: 'finish' });
  assert.equal(state.past.length, 1);
  state = graphHistoryReducer(state, { type: 'undo' });
  assert.deepEqual(state.present.graph.nodes[1].data, data);
  state = graphHistoryReducer(state, { type: 'redo' });
  assert.deepEqual(state.present.graph.nodes[1].data, { ...data, subject: 'New subject' });
});

async function mountInspector(t, graph) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost:5173' });
  const globals = { window, document: window.document, location: window.location, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const { createRoot } = await import('react-dom/client');
  const container = window.document.querySelector('main');
  const root = createRoot(container);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  const noop = () => {};
  const render = () => root.render(createElement(InspectorTabs, {
    tab: 'settings', onChange: noop, results: null,
    settings: createElement(NodeInspector, {
      graph, workflowId: 'workflow', dirty: false, onConnect: noop, onRemove: noop, onFinishEdit: noop,
      onUpdate: updated => {
        graph = { ...graph, nodes: graph.nodes.map(node => node.id === updated.id ? updated : node) };
        render();
      },
    }),
  }));
  return {
    container,
    select: id => act(() => {
      graph = { ...graph, nodes: graph.nodes.map(node => ({ ...node, selected: node.id === id })) };
      render();
    }),
    edit: (control, value) => act(() => {
      const prototype = Object.getPrototypeOf(control);
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, value);
      control.dispatchEvent(new window.Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }),
    readGraph: () => graph,
  };
}

const emailLabels = ['Recipient mode', 'Recipient source path', 'Subject template', 'Plain-text body template'];
const leadLabels = ['Name source path', 'Email source path', 'Budget source path'];
const settingLabels = container => [...container.querySelectorAll('.editor-inspector .editor-field > label')].map(label => label.textContent);

const tallyConfig = {
  formId: 'TestForm',
  mappings: {
    name: { by: 'label', value: 'Full Name' }, email: { by: 'key', value: 'question_Email' },
    budget: { by: 'label', value: 'Project Budget (INR)' },
  },
};

test('Tally setup validates distinct exact selectors, signing secret, and public origin', () => {
  const receiverPath = '/api/webhooks/receiver';
  assert.equal(tallyReceiverUrl('https://demo.example.test', receiverPath), 'https://demo.example.test' + receiverPath);
  for (const origin of ['http://demo.example.test', 'https://demo.example.test/api', 'https://secret@demo.example.test']) {
    assert.equal(tallyReceiverUrl(origin, receiverPath), undefined);
  }
  assert.match(tallySettingsError(tallyConfig, '', false), /signing secret/);
  assert.equal(tallySettingsError(tallyConfig, '', true), undefined);
  assert.match(tallySettingsError({
    ...tallyConfig, mappings: { ...tallyConfig.mappings, budget: tallyConfig.mappings.name },
  }, '', true), /different Tally question/);
});

test('the webhook inspector loads Tally settings, locks provider and protects secret editing while enabled', async t => {
  const trigger = createNode('webhookTrigger', { x: 0, y: 0 });
  const registration = {
    id: 'registration', provider: 'tally', tallyConfig, maxBodyBytes: 16384, enabled: true, keys: [],
    receiverPath: '/api/webhooks/registration', eventType: 'tally.lead.submitted',
    fields: { name: 'string', email: 'string', budget: 'number' },
  };
  const patches = [];
  t.mock.property(api.defaults, 'adapter', async config => {
    if (config.method === 'patch') {
      const patch = JSON.parse(config.data);
      patches.push(patch);
      if (typeof patch.enabled === 'boolean') registration.enabled = patch.enabled;
    }
    const data = config.url.endsWith('/webhook-registrations') ? { items: [registration] } : registration;
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  });
  const { container, select, edit } = await mountInspector(t, { nodes: [trigger], edges: [] });
  await select(trigger.id);
  const button = text => [...container.querySelectorAll('button')].find(item => item.textContent.trim() === text);
  assert.equal(button('Tally Forms').disabled, true);
  assert.equal(container.querySelector('input[type="password"]').value, '');
  assert.equal(container.querySelector('input[type="password"]').disabled, true);
  assert.equal(button('Save Tally settings').disabled, true);
  assert.ok(!settingLabels(container).includes('Required data fields'));
  await edit(container.querySelector('input[type="url"]'), 'https://demo.example.test');
  assert.match(container.querySelector('.editor-webhook-url').textContent, /https:\/\/demo\.example\.test\/api\/webhooks\/registration/);
  await act(async () => { button('Disable').click(); });
  const password = container.querySelector('input[type="password"]');
  assert.equal(password.disabled, false);
  await edit(password, 'fixture-replacement-secret');
  await act(async () => { button('Save Tally settings').click(); });
  assert.equal(password.value, '');
  await act(async () => { button('Enable').click(); });
  assert.equal(button('Save Tally settings').disabled, true);
  assert.deepEqual(patches, [
    { enabled: false }, { tallyConfig, maxBodyBytes: 16384, signingSecret: 'fixture-replacement-secret' }, { enabled: true },
  ]);
});

test('the mounted inspector shows one set of fields for the current selection', async t => {
  const warnings = [];
  t.mock.method(console, 'error', (...args) => warnings.push(args.join(' ')));
  const graph = emailGraph();
  const [manual, email] = graph.nodes;
  const lead = createNode('saveLead', { x: 400, y: 0 });
  const secondEmail = createNode('sendEmail', { x: 600, y: 0 });
  graph.nodes.push(lead, secondEmail);
  // The Send Email node has available connection targets, so Connections also renders.
  const { container, select } = await mountInspector(t, graph);
  for (const [node, labels] of [
    [email, emailLabels], [manual, []], [email, emailLabels], [lead, leadLabels],
    [secondEmail, emailLabels], [email, emailLabels], [lead, leadLabels],
  ]) {
    await select(node.id);
    assert.deepEqual(settingLabels(container), labels, `Fields for ${node.type}`);
    assert.equal(container.querySelector('.editor-settings-node strong')?.textContent, nodeCatalog[node.type].label);
    assert.equal(container.textContent.includes('starting point for a manually triggered workflow'), node.type === 'manualTrigger');
  }
  await select(undefined);
  assert.deepEqual(settingLabels(container), []);
  assert.deepEqual(warnings, []);
});

test('email values survive switching nodes and corrected templates clear visible errors', async t => {
  const graph = emailGraph();
  const [manual, email] = graph.nodes;
  email.data = { ...email.data, subject: '', text: '{{name()}}' };
  const { container, select, edit } = await mountInspector(t, graph);
  const controls = () => [...container.querySelectorAll('.editor-inspector input, .editor-inspector textarea')];

  await select(email.id);
  assert.equal(container.querySelectorAll('.editor-field-error').length, 2);
  await edit(controls()[1], data.subject);
  assert.equal(container.querySelectorAll('.editor-field-error').length, 1);
  await edit(controls()[2], data.text);
  assert.equal(container.querySelectorAll('.editor-field-error').length, 0);

  await select(manual.id);
  assert.deepEqual(settingLabels(container), []);
  await select(email.id);
  assert.deepEqual(controls().map(control => control.value), [data.recipientPath, data.subject, data.text]);
  assert.ok(controls().every(control => control.getAttribute('aria-invalid') === 'false'));
});

test('fixed email settings validate, save, and reload while retaining the templates', async t => {
  const graph = emailGraph();
  const [, email] = graph.nodes;
  const { container, select, edit, readGraph } = await mountInspector(t, graph);
  await select(email.id);
  const mode = container.querySelector('.editor-inspector select');
  assert.equal(mode.value, 'dynamic');
  await edit(mode, 'static');
  assert.deepEqual(settingLabels(container), ['Recipient mode', 'Recipient email address', ...emailLabels.slice(2)]);
  const address = container.querySelector('input[type="email"]');
  assert.equal(address.getAttribute('aria-invalid'), 'true');
  for (const invalid of ['missing-domain', 'sales@example.test,other@example.test', 're_not_a_real_key_123@example.test']) {
    await edit(address, invalid);
    assert.match(prepareGraph(graphDraft(readGraph())).error, /valid recipient email address/);
  }
  await edit(address, 'sales@example.test');
  assert.equal(address.getAttribute('aria-invalid'), 'false');
  const saved = prepareGraph(graphDraft(readGraph())).graph;
  const expected = { recipientMode: 'static', recipientEmail: 'sales@example.test', subject: data.subject, text: data.text };
  assert.deepEqual(hydrateGraph(saved).nodes[1].data, expected);
  await edit(mode, 'dynamic');
  assert.deepEqual(prepareGraph(graphDraft(readGraph())).graph.nodes[1].data, { ...data, recipientPath: 'email' });
});
