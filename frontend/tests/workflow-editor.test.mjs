import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
});
after(() => server.close());

const folder = '/src/components/workflow-editor/';
const { createNode, graphDraft, graphSignature, hydrateGraph, nodeCatalog, prepareGraph } = await server.ssrLoadModule(folder + 'graph.ts');
const { emailSettingsErrors } = await server.ssrLoadModule(folder + 'sendEmailDraft.ts');
const { graphHistoryReducer } = await server.ssrLoadModule(folder + 'useGraphHistory.ts');

const data = { recipientPath: 'contact.email', subject: 'Hi {{contact.name}}', text: 'Lead {{saveLead.id}}\nThanks!' };

function emailGraph() {
  const trigger = createNode('manualTrigger', { x: 0, y: 0 });
  const send = createNode('sendEmail', { x: 200, y: 0 });
  return { nodes: [trigger, { ...send, data }], edges: [{ id: 'send', source: trigger.id, target: send.id }] };
}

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
