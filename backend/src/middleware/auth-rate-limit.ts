import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP, SocketAddress } from 'node:net';
import type { Request, RequestHandler } from 'express';

type Action = 'login' | 'signup';
type Source = { key: string; direct: boolean };
type ProxyRequest = Pick<Request, 'rawHeaders' | 'socket'>;
const windowMs = 60_000;
const limits = {
  login: { client: 10, total: 240, direct: 30 },
  signup: { client: 5, total: 60, direct: 15 },
};

function header(req: ProxyRequest, name: string) {
  let value: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]?.toLowerCase() !== name) continue;
    if (value !== undefined) return undefined;
    value = req.rawHeaders[i + 1];
  }
  return value;
}

function clientBucket(value: string) {
  const version = isIP(value);
  if (version === 4) return value;
  if (version !== 6 || value.includes('%')) return undefined;
  const address = SocketAddress.parse('[' + value + ']:0')?.address;
  if (!address) return undefined;
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const [left, right] = address.split('::');
  const start = left ? left.split(':') : [];
  if (right === undefined) return start.slice(0, 4).join(':');
  const end = right ? right.split(':') : [];
  return [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end].slice(0, 4).join(':');
}

export function authSource(req: ProxyRequest, action: Action, now: number, production: boolean, secret?: string): Source {
  const address = header(req, 'x-nexora-auth-ip');
  const stamp = header(req, 'x-nexora-auth-time');
  const signature = header(req, 'x-nexora-auth-signature');
  if (secret && address && stamp && /^\d{13}$/.test(stamp) && Math.abs(now - Number(stamp)) <= 30_000 &&
      signature && /^[a-f0-9]{64}$/.test(signature)) {
    const expected = createHmac('sha256', secret).update(['v1', 'POST', action, stamp, address].join('\n')).digest();
    const key = clientBucket(address);
    if (key && timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return { key, direct: false };
  }
  // The public direct origin has no application-authenticated client address.
  if (production) return { key: 'direct', direct: true };
  return { key: clientBucket(req.socket.remoteAddress ?? '') ?? 'unknown', direct: false };
}

export function authRateLimit(action: Action, options: { production: boolean; secret?: string; now?: () => number }): RequestHandler {
  const now = options.now ?? Date.now;
  const policy = limits[action];
  let start = Number.NEGATIVE_INFINITY;
  let direct = 0;
  let total = 0;
  const counts = new Map<string, number>();
  return (req, res, next) => {
    const time = now();
    if (time >= start + windowMs) {
      start = time;
      direct = 0;
      total = 0;
      counts.clear();
    }
    const source = authSource(req, action, time, options.production, options.secret);
    const count = counts.get(source.key) ?? 0;
    if (source.direct ? direct >= policy.direct : count >= policy.client || total >= policy.total) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((start + windowMs - time) / 1000))));
      res.status(429).json({ error: 'Too many authentication requests. Try again shortly.' });
      return;
    }
    if (source.direct) {
      direct++;
    } else {
      total++;
      counts.set(source.key, count + 1);
    }
    next();
  };
}
