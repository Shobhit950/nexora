import { config } from 'dotenv';
import { resolve } from 'node:path';

config({ path: resolve(__dirname, '../../.env'), quiet: true });

export const databaseUrl = process.env.DATABASE_URL;
export const databaseMigrationUrl = process.env.DATABASE_MIGRATION_URL || databaseUrl;

export const databasePoolMax = Number(process.env.DATABASE_POOL_MAX ?? '10');
if (!Number.isInteger(databasePoolMax) || databasePoolMax < 1 || databasePoolMax > 100) {
  throw new Error('DATABASE_POOL_MAX must be a whole number between 1 and 100.');
}

export const authProxySecret = process.env.AUTH_PROXY_SECRET || undefined;
if (authProxySecret && Buffer.byteLength(authProxySecret) < 32) {
  throw new Error('AUTH_PROXY_SECRET must be at least 32 bytes.');
}

export const jwtAccessSecret = process.env.JWT_ACCESS_SECRET;
export const isProduction = process.env.NODE_ENV === 'production';
export const enableHttpRequest = (process.env.ENABLE_HTTP_REQUEST ?? (isProduction ? 'false' : 'true')) === 'true';

function readOrigin(value: string | undefined, variable: string, httpsOnly: boolean) {
  if (!value) return undefined;
  const url = URL.parse(value);
  if (!url || (!['http:', 'https:'].includes(url.protocol)) ||
      (httpsOnly && url.protocol !== 'https:') || url.href !== url.origin + '/') {
    throw new Error(`${variable} must be an exact ${httpsOnly ? 'HTTPS' : 'HTTP or HTTPS'} origin.`);
  }
  return url.origin;
}

export const frontendOrigin = readOrigin(process.env.FRONTEND_ORIGIN, 'FRONTEND_ORIGIN', isProduction) ??
  (isProduction ? undefined : 'http://localhost:5173');
export const publicWebhookOrigin = readOrigin(process.env.PUBLIC_WEBHOOK_ORIGIN, 'PUBLIC_WEBHOOK_ORIGIN', true);

const refreshTokenDays = Number(process.env.REFRESH_TOKEN_DAYS ?? '7');
if (!Number.isSafeInteger(refreshTokenDays) || refreshTokenDays < 1 || refreshTokenDays > 365) {
  throw new Error('REFRESH_TOKEN_DAYS must be a whole number between 1 and 365.');
}

export const refreshTokenLifetimeMs = refreshTokenDays * 24 * 60 * 60 * 1000;

export const schedulerEnabled = (process.env.SCHEDULER_ENABLED ?? 'true') === 'true';
export const schedulerPollMs = Number(process.env.SCHEDULER_POLL_MS ?? '15000');
if (!Number.isInteger(schedulerPollMs) || schedulerPollMs < 1_000 || schedulerPollMs > 60_000) {
  throw new Error('SCHEDULER_POLL_MS must be a whole number between 1000 and 60000.');
}
