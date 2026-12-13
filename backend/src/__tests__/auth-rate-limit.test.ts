import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { authRateLimit } from '../middleware/auth-rate-limit';

const secret = 'synthetic-proxy-test-key-at-least-32-bytes';
let time = 1_800_000_000_000;

function signed(ip: string, action = 'login', timestamp = time) {
  const signature = createHmac('sha256', secret).update(['v1', 'POST', action, timestamp, ip].join('\n')).digest('hex');
  return { 'x-nexora-auth-ip': ip, 'x-nexora-auth-time': String(timestamp), 'x-nexora-auth-signature': signature };
}

test('auth rate limits precede parsing, isolate signed clients, and recover after one minute', async t => {
  const app = express();
  const options = { production: true, secret, now: () => time };
  app.post('/login', authRateLimit('login', options), express.json(), (_, res) => { res.sendStatus(204); });
  app.post('/signup', authRateLimit('signup', options), express.json(), (_, res) => { res.sendStatus(204); });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = (action: string, headers: Record<string, string>, body = '{}') =>
    fetch('http://127.0.0.1:' + address.port + '/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
    });

  for (const [action, maximum] of [['login', 10], ['signup', 5]] as const) {
    for (let i = 0; i < maximum; i++) assert.equal((await request(action, signed('192.0.2.10', action))).status, 204);
    const denied = await request(action, signed('192.0.2.10', action), 'invalid-json');
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('retry-after'), '60');
    assert.equal((await request(action, signed('192.0.2.11', action))).status, 204);
  }

  for (let i = 0; i < 30; i++) {
    const ip = '192.0.2.' + (i + 20);
    const headers = { ...signed(ip, 'login', time - 31_000), 'x-forwarded-for': ip, 'x-real-ip': ip };
    assert.equal((await request('login', headers)).status, 204);
  }
  assert.equal((await request('login', signed('192.0.2.199', 'signup'))).status, 429);
  assert.equal((await request('login', { ...signed('192.0.2.199'), 'x-nexora-auth-signature': '0'.repeat(64) })).status, 429);
  const dup = { ...signed('192.0.2.199'), 'x-nexora-auth-ip': '192.0.2.199, 192.0.2.198' };
  assert.equal((await request('login', dup)).status, 429);
  assert.equal((await request('login', signed('192.0.2.199'))).status, 204);

  for (let i = 0; i < 10; i++) assert.equal((await request('login', signed('2001:db8:abcd:12::' + (i + 1)))).status, 204);
  assert.equal((await request('login', signed('2001:db8:abcd:12::100'))).status, 429);
  assert.equal((await request('login', signed('2001:db8:abcd:13::100'))).status, 204);
  time += 59_001;
  assert.equal((await request('login', signed('192.0.2.10'))).headers.get('retry-after'), '1');
  time += 999;
  assert.equal((await request('login', signed('192.0.2.10'))).status, 204);
  assert.equal((await request('login', {})).status, 204);
});
