import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { Agent } from 'node:http';
import { Socket, type TcpSocketConnectOpts } from 'node:net';
import { performance } from 'node:perf_hooks';
import { Duplex } from 'node:stream';
import { beforeEach, test, type TestContext } from 'node:test';
import tls = require('node:tls');
import { updateWorkflowSchema } from '../../validators/workflow.validator';
import { httpRequestConfigSchema, type HttpRequestConfig } from '../../validators/http-request.schema';
import { executeWorkflow } from '../execution-engine';
import { executeHttpRequest } from '../executors/http-request.executor';
import { HttpRequestError } from '../http/http-request.error';

const config = { method: 'GET', url: 'http://example.com/items' } satisfies HttpRequestConfig;
const approvedAddress = '93.184.216.34';
const dnsQueries: string[] = [];
const socketAttempts: TcpSocketConnectOpts[] = [];

beforeEach(t => {
  assert.ok('mock' in t);
  dnsQueries.length = 0;
  socketAttempts.length = 0;
  t.mock.method(Socket.prototype, 'connect', function (this: Socket, options: TcpSocketConnectOpts | [TcpSocketConnectOpts]) {
    socketAttempts.push(Array.isArray(options) ? options[0] : options);
    setImmediate(() => this.destroy(new Error('Offline socket fixture')));
    return this;
  });
  t.mock.method(Resolver.prototype, 'resolve4', async (hostname: string) => {
    dnsQueries.push(hostname);
    return [approvedAddress];
  });
  t.mock.method(Resolver.prototype, 'resolve6', async (hostname: string) => {
    dnsQueries.push(hostname);
    throw Object.assign(new Error('Offline DNS fixture'), { code: 'ENODATA' });
  });
});

function mockWire(t: TestContext, respond: (socket: Duplex) => void) {
  const requests: Buffer[] = [];
  const sockets: Duplex[] = [];
  t.mock.method(Agent.prototype, 'createConnection', () => {
    let responseScheduled = false;
    const socket = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, next) {
        requests.push(chunk);
        if (!responseScheduled) {
          responseScheduled = true;
          setImmediate(() => { if (!socket.destroyed) respond(socket); });
        }
        next();
      },
    });
    sockets.push(socket);
    return socket;
  });
  return { sockets, wire: () => Buffer.concat(requests).toString('utf8') };
}

function send(socket: Duplex, status: number, body: string, contentType = 'application/json') {
  socket.push([
    'HTTP/1.1 ' + status + ' Fixture',
    'Content-Length: ' + Buffer.byteLength(body),
    'Content-Type: ' + contentType,
    'Content-Language: en',
    'Set-Cookie: private_cookie=value',
    'Connection: close',
    '',
    body,
  ].join('\r\n'));
  socket.push(null);
}

function graph(data: HttpRequestConfig = config, transform = false) {
  const position = { x: 0, y: 0 };
  const nodes = [
    { id: 'start', type: 'manualTrigger', position, data: {} },
    { id: 'request', type: 'httpRequest', position, data },
  ];
  const edges = [{ id: 'start-request', source: 'start', target: 'request' }];
  if (transform) {
    nodes.push({ id: 'transform', type: 'transform', position, data: { operation: 'uppercase' } });
    edges.push({ id: 'request-transform', source: 'request', target: 'transform' });
  }
  return { nodes, edges };
}

function request(data: HttpRequestConfig = config, signal = new AbortController().signal) {
  return executeHttpRequest(null, data, signal);
}

function failure(reason: HttpRequestError['reason']) {
  return (error: unknown) => error instanceof HttpRequestError && error.reason === reason;
}

test('offline demo runs Manual Trigger → HTTP Request → Transform with JSON and preserved input', async t => {
  const connection = mockWire(t, socket => send(socket, 200, '{"id":1,"title":"Example"}'));
  const input = { text: 'from Nexora', fields: ['kept'], http: { status: 204 } };
  const result = await executeWorkflow(graph(config, true), input, { enableHttpRequest: true, timeoutMs: 5_000 });

  const http = {
    status: 200, ok: true, body: { id: 1, title: 'Example' },
    headers: { 'content-type': 'application/json', 'content-language': 'en' },
  };
  assert.equal(result.status, 'success');
  assert.deepEqual(result.nodes.map(node => node.nodeType), ['manualTrigger', 'httpRequest', 'transform']);
  assert.deepEqual(result.nodes[1]?.input, input);
  assert.deepEqual(result.nodes[2]?.input, { ...input, http });
  assert.deepEqual(result.output, { ...input, text: 'FROM NEXORA', http });
  assert.deepEqual(input.http, { status: 204 });
  assert.match(connection.wire(), /^GET \/items HTTP\/1\.1\r\n/i);
  assert.match(connection.wire(), /\r\nhost: example\.com\r\n/i);
  assert.match(connection.wire(), /\r\naccept-encoding: identity\r\n/i);
  assert.deepEqual(socketAttempts, []);
  t.diagnostic('Final output from the synthetic response: ' + JSON.stringify(result.output));
});

test('routes on actual HTTP output and makes no request on the unselected branch', async t => {
  const connection = mockWire(t, socket => send(socket, 200, '{"accepted":true}'));
  const { nodes, edges } = graph();
  const position = { x: 0, y: 0 };
  const input = { text: 'passed', http: { body: { accepted: false } } };
  const result = await executeWorkflow({
    nodes: [...nodes,
      { id: 'decide', type: 'condition', position, data: { field: 'http.body.accepted', operator: 'equals', value: true } },
      { id: 'transform', type: 'transform', position, data: { operation: 'uppercase' } },
      { id: 'skipped', type: 'httpRequest', position, data: { ...config, url: 'http://example.com/unselected' } },
    ],
    edges: [...edges,
      { id: 'after-request', source: 'request', target: 'decide' },
      { id: 'yes', source: 'decide', target: 'transform', sourceHandle: 'true' },
      { id: 'no', source: 'decide', target: 'skipped', sourceHandle: 'false' },
    ],
  }, input, { enableHttpRequest: true });
  assert.equal(result.status, 'success');
  assert.deepEqual(result.nodes.map(node => node.nodeId), ['start', 'request', 'decide', 'transform']);
  assert.deepEqual(result.output, {
    text: 'PASSED', http: { status: 200, ok: true, headers: { 'content-type': 'application/json', 'content-language': 'en' }, body: { accepted: true } },
  });
  assert.equal(connection.sockets.length, 1);
  assert.doesNotMatch(connection.wire(), /unselected/);
});

test('POST sends JSON bytes and only allowed caller headers', async t => {
  const connection = mockWire(t, socket => send(socket, 201, '{"saved":true}', 'application/example+json'));
  const result = await request({
    ...config, method: 'POST', headers: { Accept: 'application/json' }, requestBody: { title: 'café' },
  });
  assert.deepEqual(result, {
    input: null,
    http: {
      status: 201, ok: true, body: { saved: true },
      headers: { 'content-type': 'application/example+json', 'content-language': 'en' },
    },
  });
  const wire = connection.wire();
  assert.match(wire, /^POST \/items HTTP\/1\.1\r\n/i);
  assert.match(wire, /\r\naccept: application\/json\r\n/i);
  assert.match(wire, /\r\ncontent-type: application\/json\r\n/i);
  assert.match(wire, /\r\ncontent-length: 17\r\n/i);
  assert.ok(wire.endsWith('\r\n\r\n{"title":"café"}'));
});

test('POST can omit the body or send explicit JSON null', async t => {
  const connection = mockWire(t, socket => send(socket, 204, ''));
  await request({ ...config, method: 'POST' });
  assert.doesNotMatch(connection.wire(), /content-type:/i);
  await request({ ...config, method: 'POST', requestBody: null });
  assert.ok(connection.wire().endsWith('\r\n\r\nnull'));
});

test('returns UTF-8 text and wraps incoming scalar and array values', async t => {
  mockWire(t, socket => send(socket, 200, 'Plain text', 'text/plain; charset=utf-8'));
  for (const input of ['keep', [3, 'keep'], 42, false]) {
    assert.deepEqual(await executeHttpRequest(input, config, new AbortController().signal), {
      input,
      http: {
        status: 200, ok: true, body: 'Plain text',
        headers: { 'content-type': 'text/plain; charset=utf-8', 'content-language': 'en' },
      },
    });
  }
});

for (const status of [400, 500]) {
  test('returns completed HTTP ' + status + ' as ok:false', async t => {
    mockWire(t, socket => send(socket, status, '{"message":"upstream error"}'));
    const result = await executeWorkflow(graph(), null, { enableHttpRequest: true });
    assert.equal(result.status, 'success');
    assert.deepEqual(result.output, {
      input: null,
      http: {
        status, ok: false, body: { message: 'upstream error' },
        headers: { 'content-type': 'application/json', 'content-language': 'en' },
      },
    });
  });
}

test('network and truncated-stream failures are sanitized', async t => {
  let calls = 0;
  mockWire(t, socket => {
    if (++calls === 1) return socket.destroy(new Error('sensitive upstream connection detail'));
    socket.push('HTTP/1.1 200 Fixture\r\nContent-Length: 20\r\n\r\npartial');
    socket.push(null);
  });
  const result = await executeWorkflow(graph(), null, { enableHttpRequest: true });
  assert.ok(result.status === 'failed');
  assert.equal(result.error.code, 'NODE_EXECUTION_FAILED');
  assert.doesNotMatch(JSON.stringify(result), /sensitive upstream connection detail/);
  await assert.rejects(request(), failure('NETWORK'));
});

test('node timeout aborts a stalled response body and closes the socket', { timeout: 2_000 }, async t => {
  const connection = mockWire(t, socket => {
    socket.push('HTTP/1.1 200 Fixture\r\nContent-Length: 20\r\n\r\npartial');
  });
  await assert.rejects(request({ ...config, timeoutMs: 100 }), failure('TIMEOUT'));
  assert.equal(connection.sockets.length, 1);
  assert.equal(connection.sockets[0]?.destroyed, true);
});

test('node timeout cancels pending DNS without dialing', { timeout: 2_000 }, async t => {
  const pending: ((reason: Error) => void)[] = [];
  const neverResolve = () => new Promise<string[]>((_resolve, reject) => pending.push(reject));
  t.mock.method(Resolver.prototype, 'resolve4', neverResolve);
  t.mock.method(Resolver.prototype, 'resolve6', neverResolve);
  t.mock.method(Resolver.prototype, 'cancel', () => {
    for (const reject of pending.splice(0)) reject(new Error('Cancelled fixture lookup'));
  });
  await assert.rejects(request({ ...config, timeoutMs: 25 }), failure('TIMEOUT'));
  assert.equal(pending.length, 0);
  assert.deepEqual(socketAttempts, []);
});

test('workflow cancellation stops the HTTP request and skips the next node', { timeout: 2_000 }, async t => {
  const controller = new AbortController();
  const connection = mockWire(t, () => controller.abort('sensitive abort reason'));
  const result = await executeWorkflow(graph(config, true), null, {
    enableHttpRequest: true, signal: controller.signal, timeoutMs: 5_000,
  });
  assert.ok(result.status === 'cancelled');
  assert.equal(result.error.code, 'ABORTED');
  assert.deepEqual(result.nodes.map(node => node.status), ['success', 'cancelled']);
  assert.equal(connection.sockets[0]?.destroyed, true);
  assert.doesNotMatch(JSON.stringify(result), /sensitive abort reason/);
});

test('the workflow deadline takes precedence over a longer HTTP timeout', { timeout: 2_000 }, async t => {
  const connection = mockWire(t, () => {});
  const result = await executeWorkflow(graph({ ...config, timeoutMs: 5_000 }, true), null, {
    timeoutMs: 100, enableHttpRequest: true,
  });
  assert.ok(result.status === 'cancelled');
  assert.equal(result.error.code, 'TIMEOUT');
  assert.deepEqual(result.nodes.map(node => node.status), ['success', 'cancelled']);
  assert.equal(connection.sockets[0]?.destroyed, true);
});

test('an elapsed workflow deadline prevents DNS and connection attempts before its timer fires', async () => {
  await assert.rejects(
    executeHttpRequest(null, config, new AbortController().signal, performance.now() - 1),
    failure('TIMEOUT'),
  );
  assert.deepEqual(dnsQueries, []);
  assert.deepEqual(socketAttempts, []);
});

test('caps chunked responses during streaming and rejects oversized declared lengths', async t => {
  let calls = 0;
  const connection = mockWire(t, socket => {
    if (++calls === 1) {
      socket.push('HTTP/1.1 200 Fixture\r\nTransfer-Encoding: chunked\r\n\r\n');
      const chunk = 'x'.repeat(32 * 1024);
      for (let index = 0; index < 2; index++) socket.push('8000\r\n' + chunk + '\r\n');
      socket.push('1\r\nx\r\n'); // No final chunk: the cap must fire before the stream ends.
    } else {
      socket.push('HTTP/1.1 200 Fixture\r\nContent-Length: 65537\r\n\r\n');
    }
  });
  await assert.rejects(request(), failure('RESPONSE_LIMIT'));
  await assert.rejects(request(), failure('RESPONSE_LIMIT'));
  assert.ok(connection.sockets.every(socket => socket.destroyed));
});

test('rejects unsupported encodings, media types and unsafe or malformed JSON', async t => {
  const responses = [
    (socket: Duplex) => socket.push('HTTP/1.1 200 Fixture\r\nContent-Encoding: gzip\r\nContent-Length: 50\r\n\r\n'),
    (socket: Duplex) => send(socket, 200, 'binary', 'application/octet-stream'),
    (socket: Duplex) => send(socket, 200, '{"__proto__":{"polluted":true}}'),
    (socket: Duplex) => send(socket, 200, '{"a":1e999}'),
    (socket: Duplex) => send(socket, 200, '{missing'),
  ];
  mockWire(t, socket => responses.shift()?.(socket));
  for (let index = 0; index < 5; index++) await assert.rejects(request(), failure('RESPONSE_FORMAT'));
});

test('does not follow an HTTP redirect or return its Location', async t => {
  const connection = mockWire(t, socket => {
    socket.push('HTTP/1.1 302 Fixture\r\nLocation: https://other.example.com/\r\nContent-Length: 0\r\n\r\n');
  });
  await assert.rejects(request(), failure('REDIRECT'));
  assert.deepEqual(dnsQueries, ['example.com.', 'example.com.']);
  assert.equal(connection.sockets.length, 1);
  assert.equal(connection.sockets[0]?.destroyed, true);
});

test('rejects unsupported methods, URL variants, body and timeout settings', async () => {
  const urls = [
    'example.com', 'http://', 'ftp://example.com/', 'file:///tmp/a', 'https://u:p@example.com/',
    'https://@example.com/', 'https://example.com:4430/', 'https://example.com/?q=1',
    'https://example.com/#fragment', 'https://example.com\\path', 'https://example.com/\nitem',
  ];
  for (const url of urls) await assert.rejects(request({ ...config, url }), failure('CONFIGURATION'));
  assert.equal(httpRequestConfigSchema.safeParse({ ...config, method: 'PUT' }).success, false);
  for (const timeoutMs of [0, 1.5, 5_001, Infinity]) {
    await assert.rejects(request({ ...config, timeoutMs }), failure('CONFIGURATION'));
  }
  await assert.rejects(request({ ...config, requestBody: null }), failure('CONFIGURATION'));
  await assert.rejects(request({ ...config, method: 'POST', requestBody: 'é'.repeat(8192) }), failure('CONFIGURATION'));
  await assert.rejects(request({ ...config, method: 'POST', requestBody: JSON.parse('{"prototype":true}') }), failure('CONFIGURATION'));
  assert.deepEqual(dnsQueries, []);
  assert.deepEqual(socketAttempts, []);
});

test('validates header allowlist, casing, length and line breaks', async () => {
  const invalid = [
    { Authorization: 'Bearer example' }, { Cookie: 'session=example' }, { 'X-API-Key': 'example' },
    { Host: 'example.com' }, { 'Proxy-Authorization': 'example' }, { 'Metadata-Flavor': 'test' },
    { 'Content-Length': '100' }, { 'Transfer-Encoding': 'chunked' }, { Connection: 'keep-alive' },
    { Accept: 'text/plain\r\nX-Foo: test' }, { Accept: 'a'.repeat(257) }, { Accept: 'a', accept: 'b' },
    { Accept: 'a', 'Accept-Language': 'en', 'Content-Language': 'en', Extra: 'b' },
  ];
  for (const headers of invalid) {
    await assert.rejects(request({ ...config, headers: headers as Record<string, string> }), failure('CONFIGURATION'));
  }
  assert.deepEqual(dnsQueries, []);
});

test('blocks local names and IPv4/IPv6 special-use addresses before dialing', async () => {
  const hosts = [
    'localhost.', 'nested.localhost', 'metadata.google.internal', 'host.local', '127.0.0.1',
    '10.1.2.3', '172.16.1.2', '192.168.1.2', '169.254.169.254', '100.100.100.200', '168.63.129.16',
    '192.0.2.1', '198.18.0.1', '224.0.0.1', '[::1]', '[::]', '[fc00::1]', '[fe80::1]', '[ff02::1]',
    '[2001:db8::1]', '[3fff::1]', '[::ffff:7f00:1]', '[64:ff9b::a9fe:a9fe]', '[2002:7f00:1::]',
    '127.1', '2130706433', '0177.0.0.1', '0x7f000001', '%31%32%37.0.0.1',
  ];
  for (const host of hosts) await assert.rejects(request({ ...config, url: 'http://' + host + '/' }), failure('DESTINATION'));
  assert.deepEqual(dnsQueries, []);
  assert.deepEqual(socketAttempts, []);
});

test('rejects mixed public and private DNS answers without opening a socket', async t => {
  t.mock.method(Resolver.prototype, 'resolve6', async () => ['fd00::1']);
  await assert.rejects(request(), failure('DESTINATION'));
  assert.deepEqual(socketAttempts, []);
});

test('fails closed when a DNS family fails unexpectedly', async t => {
  t.mock.method(Resolver.prototype, 'resolve6', async () => {
    throw Object.assign(new Error('resolver detail'), { code: 'SERVFAIL' });
  });
  await assert.rejects(request(), failure('DNS'));
  assert.deepEqual(socketAttempts, []);
});

test('native HTTP connects only to the pinned address and never resolves the hostname again', async t => {
  let lookups = 0;
  t.mock.method(Resolver.prototype, 'resolve4', async () => [++lookups === 1 ? approvedAddress : '127.0.0.1']);
  await assert.rejects(request(), failure('NETWORK'));
  assert.equal(lookups, 1);
  assert.deepEqual(socketAttempts.map(({ host, family, port }) => ({ host, family, port })), [
    { host: approvedAddress, family: 4, port: 80 },
  ]);
});

test('native HTTP can pin a public IPv6 answer when the hostname has only AAAA records', async t => {
  t.mock.method(Resolver.prototype, 'resolve4', async () => []);
  const ipv6 = '2606:4700::1111';
  t.mock.method(Resolver.prototype, 'resolve6', async () => [ipv6]);
  await assert.rejects(request(), failure('NETWORK'));
  assert.deepEqual(socketAttempts.map(({ host, family }) => ({ host, family })), [{ host: ipv6, family: 6 }]);
});

test('native HTTPS dials the pinned IP and verifies TLS against the logical hostname', async t => {
  const connect = t.mock.method(tls, 'connect');
  await assert.rejects(request({ ...config, url: 'https://example.com/items' }), failure('NETWORK'));
  assert.equal(connect.mock.callCount(), 1);
  const options = connect.mock.calls[0]?.arguments[0] as unknown as tls.ConnectionOptions;
  assert.equal(options.servername, 'example.com');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.minVersion, 'TLSv1.2');
  const certificate = { subjectaltname: 'DNS:example.com' } as tls.PeerCertificate;
  assert.equal(options.checkServerIdentity?.(approvedAddress, certificate), undefined);
  const error = options.checkServerIdentity?.(approvedAddress, {
    subjectaltname: 'IP Address:' + approvedAddress,
  } as tls.PeerCertificate) as NodeJS.ErrnoException | undefined;
  assert.equal(error?.code, 'ERR_TLS_CERT_ALTNAME_INVALID');
  assert.equal(socketAttempts[0]?.host, approvedAddress);
  assert.equal(socketAttempts[0]?.port, 443);
});

test('saved workflows accept HTTP while standalone runs still require opt-in', async () => {
  const definition = graph();
  const result = await executeWorkflow(definition);
  assert.ok(result.status === 'failed' && result.error.code === 'INVALID_GRAPH');
  assert.equal(updateWorkflowSchema.safeParse(definition).success, true);
  assert.deepEqual(dnsQueries, []);
});

test('saved HTTP configuration rejects credential fields and recognizable credentials', () => {
  for (const data of [
    { ...config, url: 'https://example.com/Bearer%20test-fixture' },
    { ...config, headers: { accept: 'Bearer test-fixture' } },
    { ...config, headers: { authorization: 'fixture' } },
    { ...config, method: 'POST', requestBody: { nested: [{ 'api-key': 'fixture' }] } },
    { ...config, method: 'POST', requestBody: { value: 'eyJfixture.fixture.fixture' } },
    { ...config, apiKey: 'fixture' },
  ]) {
    assert.equal(updateWorkflowSchema.safeParse(graph(data as HttpRequestConfig)).success, false);
  }
  const allowed = updateWorkflowSchema.parse(graph({
    method: 'POST', url: 'https://example.com/items', headers: { Accept: 'application/json' }, requestBody: null,
  }));
  assert.deepEqual(allowed.nodes?.[1]?.data, {
    method: 'POST', url: 'https://example.com/items', headers: { accept: 'application/json' }, requestBody: null, timeoutMs: 3000,
  });
});
