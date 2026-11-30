import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { HttpRequestError } from './http-request.error';

type Destination = { address: string; family: 4 | 6; hostname: string };

// Conservatively exclude special-purpose ranges, including anycast and transition services.
const blocked = new BlockList();
const ipv4Subnets = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const;
for (const [address, prefix] of ipv4Subnets) blocked.addSubnet(address, prefix, 'ipv4');
blocked.addAddress('168.63.129.16', 'ipv4'); // Azure platform virtual IP.

const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');
const ipv6Subnets = [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20],
] as const;
for (const [address, prefix] of ipv6Subnets) blocked.addSubnet(address, prefix, 'ipv6');

function isPublicAddress(address: string, family: 4 | 6): boolean {
  if (address.includes('%') || isIP(address) !== family) return false;
  if (family === 4) return !blocked.check(address, 'ipv4');
  return ipv6Global.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

async function resolveAddresses(hostname: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });

  function handleMissingFamily(error: unknown): string[] {
    if ((error as NodeJS.ErrnoException)?.code === 'ENODATA') return [];
    throw new HttpRequestError('DNS');
  }

  try {
    // Query an absolute name and check both address families before selecting one.
    const [ipv4, ipv6] = await Promise.all([
      resolver.resolve4(hostname + '.').catch(handleMissingFamily),
      resolver.resolve6(hostname + '.').catch(handleMissingFamily),
    ]);
    return [
      ...ipv4.map(address => ({ address, family: 4 as const })),
      ...ipv6.map(address => ({ address, family: 6 as const })),
    ];
  } finally {
    resolver.cancel();
    signal.removeEventListener('abort', cancel);
  }
}

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const blockedSuffix = /(?:^|\.)(?:localhost|localdomain|local|internal|lan|home\.arpa|invalid|test|onion)$/;

/** Check literal addresses and hostname syntax without doing any DNS or network I/O. */
export function getPublicHttpHost(url: URL) {
  const hostname = url.hostname.replace(/^\[|\]$|\.$/g, '');
  const family = isIP(hostname);
  if (family === 4 || family === 6) {
    return isPublicAddress(hostname, family) ? { hostname, family } : undefined;
  }

  if (hostname.length > 253 || !hostname.includes('.') || blockedSuffix.test(hostname)
    || !hostname.split('.').every(label => dnsLabel.test(label))) return undefined;
  return { hostname, family };
}

export async function resolvePublicDestination(url: URL, signal: AbortSignal): Promise<Destination> {
  const host = getPublicHttpHost(url);
  if (!host) throw new HttpRequestError('DESTINATION');
  const { hostname, family } = host;
  if (family === 4 || family === 6) return { address: hostname, family, hostname };

  const addresses = await resolveAddresses(hostname, signal);
  const selected = addresses[0];
  if (!selected) throw new HttpRequestError('DNS');
  if (addresses.some(({ address, family }) => !isPublicAddress(address, family))) {
    throw new HttpRequestError('DESTINATION');
  }
  return { ...selected, hostname };
}
