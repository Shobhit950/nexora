import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createAuthProxy } from '../auth-proxy.mjs';

test('the Vercel auth function signs only the platform IP and relays cookie and retry headers', async () => {
  const secret = 'synthetic-proxy-test-key-at-least-32-bytes';
  const origin = 'https://api.example.test';
  const req = new Request('https://app.example.test/api/auth/login', { method: 'POST', body: '{}', headers: {
    origin: 'https://app.example.test', 'content-type': 'application/json',
    'x-vercel-forwarded-for': '192.0.2.10', 'x-forwarded-for': '192.0.2.20', 'x-nexora-auth-ip': '192.0.2.30',
  } });
  const handler = createAuthProxy('login', {
    env: { AUTH_PROXY_SECRET: secret, BACKEND_ORIGIN: origin },
    async fetch(url, options) {
      assert.equal(url.href, origin + '/api/auth/login');
      assert.equal(options.headers.origin, req.headers.get('origin'));
      assert.equal(options.headers['x-nexora-auth-ip'], '192.0.2.10');
      assert.equal(options.headers['x-forwarded-for'], undefined);
      const expected = createHmac('sha256', secret)
        .update(['v1', 'POST', 'login', options.headers['x-nexora-auth-time'], '192.0.2.10'].join('\n')).digest('hex');
      assert.equal(options.headers['x-nexora-auth-signature'], expected);
      assert.equal(options.body.toString(), '{}');
      return new Response('{}', { status: 429, headers: [
        ['retry-after', '55'], ['set-cookie', 'a=1; Secure'], ['set-cookie', 'b=2; Secure'],
      ] });
    },
  });
  const reply = await handler(req);
  assert.equal(reply.status, 429);
  assert.equal(reply.headers.get('retry-after'), '55');
  assert.deepEqual(reply.headers.getSetCookie(), ['a=1; Secure', 'b=2; Secure']);
});

test('the production rewrites leave login and signup to their Node functions', async () => {
  process.env.BACKEND_ORIGIN = 'https://api.example.test';
  delete process.env.VITE_API_BASE_URL;
  const { config } = await import('../vercel.mjs');
  assert.deepEqual(config.rewrites.filter(rule => rule.source.startsWith('/api/auth')).map(rule => rule.source),
    ['/api/auth/me', '/api/auth/refresh', '/api/auth/logout']);
});

test('the auth function rejects oversized bodies without contacting the API', async () => {
  const req = new Request('https://app.example.test/api/auth/signup', {
    method: 'POST', body: Buffer.alloc(16 * 1024 + 1),
    headers: { 'x-vercel-forwarded-for': '192.0.2.10' },
  });
  const handler = createAuthProxy('signup', {
    env: { AUTH_PROXY_SECRET: 'synthetic-proxy-test-key-at-least-32-bytes', BACKEND_ORIGIN: 'https://api.example.test' },
    async fetch() { assert.fail('An oversized request must stay at the proxy'); },
  });
  assert.equal((await handler(req)).status, 413);
});
