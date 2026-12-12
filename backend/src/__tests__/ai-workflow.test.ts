import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test, type TestContext } from 'node:test';
import type { WorkflowNode } from '../db/workflow.types';
import { salesNotificationGraph, salesRecipient } from './email.fixtures';
import { json, startTestServer } from './workflow-run.fixtures';

// Exercise the mounted route and real JWT middleware with no available database.
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';
process.env.JWT_ACCESS_SECRET = 'test-only-signing-secret-for-ai-workflow-generation';
const { default: app } = require('../app') as typeof import('../app');
const { signAccessToken } = require('../services/access-token.service') as typeof import('../services/access-token.service');
const { missingHttpUrl, missingRecipient } = require('../validators/ai-workflow.schema') as typeof import('../validators/ai-workflow.schema');

const url = 'https://openrouter.ai/api/v1/chat/completions';
const groqUrl = 'https://api.groq.com/openai/v1/chat/completions';
const fakeKey = 'sk-or-v1-test-only-secret-value';
const fakeModel = 'example/test-model';
const fakeGroqKey = 'mock-groq-key-not-for-real-use';
const realFetch = globalThis.fetch;
const position = { x: 0, y: 0 };
const trigger = { id: 'start', type: 'manualTrigger', position, data: {} };
const email = {
  id: 'welcome', type: 'sendEmail', position: { x: 260, y: 0 },
  data: { recipientPath: 'email', subject: 'Hello {{name}}', text: 'Welcome!' },
};
const simple = { name: 'Welcome email', nodes: [trigger, email], edges: [{ id: 'send', source: 'start', target: 'welcome' }] };
const candidate = (workflow: unknown) => ({ status: 'draft', workflow });
const completion = (output: unknown) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });

let server: Awaited<ReturnType<typeof startTestServer>>;
let testWindow = 1_800_000_000_000;
before(async () => { server = await startTestServer(app); });
after(async () => { await server?.close(); });

function mockProvider(
  t: TestContext,
  reply: (init: RequestInit) => Response = () => completion(candidate(simple)),
  provider?: 'groq' | 'openrouter',
) {
  const env = {
    ...process.env,
    OPENROUTER_API_KEY: fakeKey, OPENROUTER_MODEL: fakeModel,
    GROQ_API_KEY: fakeGroqKey, GROQ_MODEL: '',
  };
  t.mock.property(process, 'env', env);
  if (provider) process.env.AI_PROVIDER = provider;
  else delete process.env.AI_PROVIDER;
  testWindow += 60_000;
  const now = testWindow;
  t.mock.method(Date, 'now', () => now);
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    assert.ok(typeof resource === 'string');
    if (resource.startsWith(server.url + '/')) return realFetch(resource, init);
    assert.equal(resource, provider === 'groq' ? groqUrl : url);
    assert.ok(init);
    calls.push(init);
    return reply(init);
  });
  return calls;
}

const token = () => signAccessToken(randomUUID());
const request = (init: RequestInit) => fetch(server.url + '/api/ai/workflows/generate', { method: 'POST', ...init });
const generate = (prompt: string, auth = token()) => request(json({ prompt }, auth));

test('requires authentication before parsing the request or calling the provider', async t => {
  const calls = mockProvider(t);
  for (const auth of [undefined, 'invalid-token']) {
    const response = await request({ ...json({}, auth), body: '{' });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(calls.length, 0);
});

test('rejects blank, missing, malformed and oversized requests without a provider call', async t => {
  const calls = mockProvider(t);
  const auth = token();
  for (const body of [{}, { prompt: 5 }, { prompt: '   ' }, { prompt: 'x'.repeat(2001) },
    { prompt: 'email', model: 'override' }, { prompt: 'email', provider: 'groq' }]) {
    const response = await request(json(body, auth));
    assert.equal(response.status, 400);
    assert.match(await response.text(), /INVALID_PROMPT/);
  }
  assert.equal((await request({ ...json({}, auth), body: '{' })).status, 400);
  assert.equal((await generate('x'.repeat(17 * 1024), auth)).status, 413);
  assert.equal(calls.length, 0);
});

test('returns a simple email draft and sends only the prompt and server-selected model to OpenRouter', async t => {
  const calls = mockProvider(t);
  const prompt = 'Send a welcome email to the email from my manual run.';
  const res = await generate('  ' + prompt + '  ');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const draft = await res.json() as { workflow: unknown; configurationNeeded: { nodeId: string; field: string }[] };
  assert.deepEqual(draft.workflow, simple);
  assert.deepEqual(draft.configurationNeeded.map(({ nodeId, field }) => [nodeId, field]), [['welcome', 'delivery']]);
  assert.doesNotMatch(JSON.stringify(draft), /sk-or-v1|test-model/);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(new Headers(call?.headers).get('Authorization'), 'Bearer ' + fakeKey);
  assert.equal(call?.redirect, 'error');
  const payload = JSON.parse(String(call?.body));
  assert.equal(payload.model, fakeModel);
  assert.deepEqual(payload.response_format, { type: 'json_object' });
  assert.deepEqual(payload.provider, { require_parameters: true });
  assert.deepEqual(payload.messages[1], { role: 'user', content: prompt });
  assert.doesNotMatch(String(call?.body), /sk-or-v1/);
});

test('Groq validates a lead draft, preserves both Condition handles and honors the configured model', async t => {
  const graph = salesNotificationGraph('webhookTrigger');
  const expected = {
    name: 'Lead handling',
    nodes: [...graph.nodes, { id: 'wait', type: 'delay', position, data: { durationMs: 1000 } }],
    edges: [...graph.edges, { id: 'otherwise', source: 'budget', target: 'wait', sourceHandle: 'false' }],
  };
  const calls = mockProvider(t, () => completion(candidate(expected)), 'groq');
  const prompt = `Receive a webhook, save the lead and welcome them. Notify ${salesRecipient} if budget exceeds 50000, otherwise wait a second.`;
  const response = await generate(prompt);
  assert.equal(response.status, 200);
  const body = await response.json() as { workflow: unknown; configurationNeeded: { field: string }[] };
  assert.deepEqual(body.workflow, expected);
  assert.deepEqual(body.configurationNeeded.map(item => item.field), ['registration', 'delivery', 'delivery']);
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
  assert.equal((await generate(prompt)).status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => JSON.parse(String(call.body)).model), ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
  for (const call of calls) {
    assert.equal(new Headers(call.headers).get('Authorization'), 'Bearer ' + fakeGroqKey);
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal);
    const payload = JSON.parse(String(call.body));
    assert.equal(payload.stream, false);
    assert.equal(payload.max_completion_tokens, 6_000);
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    assert.equal(Object.hasOwn(payload, 'provider'), false);
    assert.doesNotMatch(String(call.body), /mock-groq-key|sk-or-v1/);
  }
});

test('Groq rejects malformed JSON, credential echoes, and sanitized upstream failures including 429', async t => {
  let reply = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{invalid JSON' } }] });
  const calls = mockProvider(t, () => reply(), 'groq');
  const log = t.mock.method(console, 'error', () => {});
  for (const credential of [fakeGroqKey, 'gsk_example_fake_credential_for_test']) {
    const rejected = await generate('Use ' + credential);
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /SENSITIVE_PROMPT/);
  }
  assert.equal(calls.length, 0);

  const invalid = await generate('Send an email.');
  assert.equal(invalid.status, 502);
  assert.match(await invalid.text(), /INVALID_AI_RESPONSE/);
  reply = () => completion(candidate({ ...simple, description: fakeGroqKey }));
  const echoed = await generate('Send an email.');
  assert.equal(echoed.status, 502);
  assert.match(await echoed.text(), /INVALID_AI_GRAPH/);

  for (const status of [401, 429, 500]) {
    reply = () => Response.json({ error: 'private provider error ' + fakeGroqKey },
      { status, headers: { 'Retry-After': 'provider detail' } });
    const failed = await generate('Send an email.');
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), {
      code: 'AI_PROVIDER_ERROR', error: 'The AI provider could not generate a workflow draft.',
    });
    assert.equal(failed.headers.has('retry-after'), false);
  }
  assert.equal(calls.length, 5);
  assert.equal(log.mock.callCount(), 0);
});

test('Groq missing key and unknown provider fail closed without falling back to OpenRouter', async t => {
  const calls = mockProvider(t, undefined, 'groq');
  delete process.env.GROQ_API_KEY;
  for (const provider of ['groq', 'unsupported-provider']) {
    process.env.AI_PROVIDER = provider;
    const response = await generate('Draft a workflow.');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: 'AI_UNAVAILABLE', error: 'Workflow generation is not configured.' });
  }
  assert.equal(calls.length, 0);
});

test('Groq uses the same provider deadline and safe timeout response', async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 15_000);
    return deadline.signal;
  });
  const calls = mockProvider(t, init => {
    deadline.abort();
    init.signal?.throwIfAborted();
    throw new Error('Expected a provider abort');
  }, 'groq');
  const response = await generate('Draft a workflow.');
  assert.equal(response.status, 504);
  assert.match(await response.text(), /AI_PROVIDER_TIMEOUT/);
  assert.equal(calls.length, 1);
});

test('returns explicit placeholders and review items for missing endpoint, recipient, and field paths', async t => {
  const workflow = {
    name: 'Fetch and email',
    nodes: [trigger,
      { id: 'fetch', type: 'httpRequest', position, data: { method: 'GET', url: missingHttpUrl } },
      { id: 'map', type: 'mapping', position, data: { mappings: [{ source: 'configure.source', target: 'value' }] } },
      { ...email, data: { recipientMode: 'static', recipientEmail: missingRecipient, subject: 'Status', text: 'Value {{value}}' } },
    ],
    edges: [
      { id: 'get', source: 'start', target: 'fetch' }, { id: 'map', source: 'fetch', target: 'map' },
      { id: 'send', source: 'map', target: 'welcome' },
    ],
  };
  mockProvider(t, () => completion(candidate(workflow)));
  const response = await generate('Fetch a public endpoint, map its output, and email our sales mailbox.');
  assert.equal(response.status, 200);
  const draft = await response.json() as { workflow: { nodes: WorkflowNode[] }; configurationNeeded: { nodeId: string; field: string }[] };
  assert.equal(draft.workflow.nodes[1]?.data.url, missingHttpUrl);
  assert.equal(draft.workflow.nodes[3]?.data.recipientEmail, missingRecipient);
  assert.deepEqual(draft.configurationNeeded.map(({ nodeId, field }) => [nodeId, field]), [
    ['fetch', 'url'], ['map', 'data'], ['welcome', 'delivery'], ['welcome', 'recipientEmail'],
  ]);
});

test('explains unsupported triggers, integrations, and agents', async t => {
  const cases = [
    ['Connect to my Gmail inbox using OAuth.', 'gmailOAuth', /Gmail OAuth/],
    ['Run an autonomous AI agent.', 'autonomousAgent', /autonomous AI agent/i],
    ['Put the current workflow data into an HTTP POST body.', 'dynamicHttp', /fixed request body/i],
  ] as const;
  let feature: string;
  mockProvider(t, () => completion({ status: 'unsupported', feature }));
  for (const [prompt, reason, message] of cases) {
    feature = reason;
    const response = await generate(prompt);
    assert.equal(response.status, 422);
    const result = await response.json() as { code: string; error: string };
    assert.equal(result.code, 'UNSUPPORTED_WORKFLOW');
    assert.match(result.error, message);
  }
});

test('validates scheduled AI drafts and keeps activation outside the draft', async t => {
  const data = { mode: 'weekly', time: '09:00', weekday: 'monday', timezone: 'Asia/Kolkata' };
  const scheduled = { ...trigger, type: 'scheduleTrigger', data };
  const workflow = { name: 'Monday report', nodes: [scheduled], edges: [] };
  let reply: unknown = candidate(workflow);
  mockProvider(t, () => completion(reply));
  let res = await generate('Run every Monday at 9 AM in Asia/Kolkata.');
  assert.equal(res.status, 200);
  const proposal = await res.json();
  assert.deepEqual(proposal.workflow, workflow);
  assert.deepEqual(proposal.configurationNeeded.map(({ field }: { field: string }) => field), ['schedule']);
  for (const invalid of [
    { ...workflow, enabled: true },
    { ...workflow, nodes: [{ ...scheduled, data: { ...data, enabled: true } }] },
    { ...workflow, nodes: [{ ...scheduled, data: { ...data, timezone: '+05:30' } }] },
    { ...workflow, nodes: [trigger, { ...scheduled, id: 'extra' }] },
  ]) {
    reply = candidate(invalid);
    res = await generate('Run every Monday at 9 AM in Asia/Kolkata.');
    assert.equal(res.status, 502);
  }
});

test('rejects malformed or incomplete provider output and bounds the response body', async t => {
  let reply: () => Response;
  mockProvider(t, () => reply());
  for (const invalid of [
    () => new Response('not JSON'),
    () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'not JSON either' } }] }),
    () => Response.json({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(candidate(simple)) } }] }),
    () => new Response(Uint8Array.of(0xff)),
    () => new Response('x'.repeat(100 * 1024)),
  ]) {
    reply = invalid;
    const res = await generate('Send a welcome email.');
    assert.equal(res.status, 502);
    assert.match(await res.text(), /INVALID_AI_RESPONSE/);
  }
});

test('rejects unsupported nodes, bad edges, incorrect branch handles and oversized graphs', async t => {
  let result: unknown;
  const lead = { name: 'Lead handling', ...salesNotificationGraph('manualTrigger') };
  mockProvider(t, () => completion(candidate(result)));
  for (const [graph, expected] of [
    [{ ...simple, nodes: [trigger, { ...email, type: 'gmail' }] }, /node type is unsupported/i],
    [{ ...simple, edges: [{ ...simple.edges[0], target: 'missing' }] }, /node that does not exist/i],
    [{ ...lead, edges: lead.edges.map(edge => edge.id === 'notify' ? { ...edge, sourceHandle: 'yes' } : edge) }, /true or false/i],
    [{ ...simple, nodes: Array.from({ length: 21 }, () => trigger) }, /limit of 20 nodes/i],
  ] as const) {
    result = graph;
    const response = await generate('Generate a workflow.');
    assert.equal(response.status, 502);
    const error = await response.json() as { code: string; error: string };
    assert.equal(error.code, 'INVALID_AI_GRAPH');
    assert.match(error.error, expected);
  }
});

test('checks literal HTTP destinations against the prompt and existing trigger and public-host rules', async t => {
  let address = 'https://api.example.com/status';
  let type = 'manualTrigger';
  mockProvider(t, () => completion(candidate({ ...simple, nodes: [
    { ...trigger, type }, { ...email, type: 'httpRequest', data: { method: 'GET', url: address } },
  ] })));
  assert.equal((await generate(`Fetch ${address}.`)).status, 200);
  const invented = await generate('Fetch a public endpoint.');
  assert.equal(invented.status, 502);
  assert.match(await invented.text(), /URL that was not supplied/);
  type = 'webhookTrigger';
  assert.equal((await generate(`On a webhook fetch ${address}.`)).status, 422);
  type = 'manualTrigger';
  address = 'http://127.0.0.1';
  const unsafe = await generate(`Fetch ${address}.`);
  assert.equal(unsafe.status, 502);
  assert.match(await unsafe.text(), /public URL/);
});

test('keeps secrets out of prompts sent to the provider, drafts, provider errors, and logs', async t => {
  let reply = () => completion(candidate({ ...simple, description: fakeKey }));
  const calls = mockProvider(t, () => reply());
  const log = t.mock.method(console, 'error', () => {});
  const secretPrompt = await generate(`Use ${fakeKey} to send a welcome email.`);
  assert.equal(secretPrompt.status, 400);
  assert.match(await secretPrompt.text(), /SENSITIVE_PROMPT/);
  assert.equal(calls.length, 0);
  const echoed = await generate('Send a welcome email.');
  assert.equal(echoed.status, 502);
  assert.equal((await echoed.text()).includes(fakeKey), false);

  reply = () => Response.json({ error: { message: 'private provider detail ' + fakeKey } }, { status: 500 });
  const failure = await generate('Send a welcome email.');
  assert.equal(failure.status, 502);
  assert.deepEqual(await failure.json(), { code: 'AI_PROVIDER_ERROR', error: 'The AI provider could not generate a workflow draft.' });
  reply = () => { throw new Error('network detail ' + fakeKey); };
  assert.match(await (await generate('Send a welcome email.')).text(), /AI_PROVIDER_ERROR/);
  assert.equal(log.mock.callCount(), 0);
});

test('handles missing provider configuration and a provider timeout', async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 15_000);
    return deadline.signal;
  });
  const calls = mockProvider(t, init => {
    deadline.abort();
    init.signal?.throwIfAborted();
    throw new Error('Expected a provider abort');
  });
  delete process.env.OPENROUTER_MODEL;
  assert.equal((await generate('Send an email.')).status, 503);
  assert.equal(calls.length, 0);
  process.env.OPENROUTER_MODEL = fakeModel;
  const response = await generate('Send an email.');
  assert.equal(response.status, 504);
  assert.match(await response.text(), /AI_PROVIDER_TIMEOUT/);
});

test('limits repeated requests per user and across users', async t => {
  const calls = mockProvider(t);
  const auth = token();
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await generate('Send an email.', auth)).status, 200);
  const limited = await generate('Send an email.', auth);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  for (let attempt = 5; attempt < 20; attempt++) assert.equal((await generate('Send an email.')).status, 200);
  assert.equal((await generate('Send an email.')).status, 429);
  assert.equal(calls.length, 20);
});
