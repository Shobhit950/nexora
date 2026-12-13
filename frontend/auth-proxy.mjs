import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const maxBodyBytes = 16 * 1024;

function failure(status, error, headers = {}) {
  return Response.json({ error }, { status, headers: { ...headers, 'cache-control': 'no-store' } });
}

export function createAuthProxy(action, options = {}) {
  const env = options.env ?? process.env;
  const send = options.fetch ?? fetch;
  return async function handler(request) {
    if (request.method !== 'POST') return failure(405, 'Method not allowed', { allow: 'POST' });
    const secret = env.AUTH_PROXY_SECRET;
    const backend = URL.parse(env.BACKEND_ORIGIN || '');
    if (!secret || Buffer.byteLength(secret) < 32 || backend?.protocol !== 'https:' || backend.href !== backend.origin + '/') {
      return failure(503, 'Authentication is unavailable');
    }
    const ip = request.headers.get('x-vercel-forwarded-for');
    if (!ip || !isIP(ip) || ip.includes('%')) return failure(400, 'Invalid authentication request');
    const headers = {};
    for (const name of ['origin', 'content-type', 'content-encoding']) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    if (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') {
      return failure(415, 'Invalid authentication request');
    }

    try {
      const chunks = [];
      let bytes = 0;
      if (request.body) {
        for await (const chunk of request.body) {
          bytes += chunk.byteLength;
          if (bytes > maxBodyBytes) return failure(413, 'Invalid authentication request');
          chunks.push(chunk);
        }
      }
      const time = String(Date.now());
      const signature = createHmac('sha256', secret).update(['v1', 'POST', action, time, ip].join('\n')).digest('hex');
      const response = await send(new URL('/api/auth/' + action, backend), {
        method: 'POST', body: Buffer.concat(chunks), redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { ...headers, 'x-nexora-auth-ip': ip, 'x-nexora-auth-time': time, 'x-nexora-auth-signature': signature },
      });
      const outgoing = new Headers({ 'cache-control': 'no-store' });
      for (const name of ['content-type', 'retry-after']) {
        const value = response.headers.get(name);
        if (value) outgoing.set(name, value);
      }
      for (const cookie of response.headers.getSetCookie()) outgoing.append('set-cookie', cookie);
      return new Response(response.body, { status: response.status, headers: outgoing });
    } catch {
      return failure(502, 'Authentication is unavailable');
    }
  };
}
