import { z } from 'zod';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { isSafeWorkflowJson } from './workflow-json';

export const maxHttpRequestBodyBytes = 16 * 1024;
export const maxHttpTimeoutMs = 5_000;
const allowedHeaders = new Set(['accept', 'accept-language', 'content-language']);
const credentialNames = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'password', 'passwd', 'passphrase',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apitoken', 'sessiontoken', 'apikey',
  'secret', 'clientsecret', 'privatekey', 'secretkey', 'credential', 'credentials',
]);

function looksLikeCredential(value: string): boolean {
  return /(?:^|\s)(?:Bearer|Basic)\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value);
}

function containsCredential(value: WorkflowJsonValue): boolean {
  if (typeof value === 'string') return looksLikeCredential(value);
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsCredential);
  return Object.entries(value).some(([key, entry]) =>
    credentialNames.has(key.toLowerCase().replace(/[^a-z0-9]/g, '')) || containsCredential(entry));
}

function isSupportedUrl(value: string): boolean {
  if (!/^https?:\/\/[^/]+/i.test(value) || /[\s\p{Cc}\\?#]/u.test(value)) return false;
  const authority = value.slice(value.indexOf('//') + 2).split('/')[0];
  if (authority?.includes('@')) return false;
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password && !url.port);
}

function areSafeHeaders(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const entries = Object.entries(value);
  const names = new Set<string>();
  if (entries.length > allowedHeaders.size) return false;

  for (const [name, header] of entries) {
    if (!/^[a-z-]+$/i.test(name)) return false;
    const normalized = name.toLowerCase();
    if (!allowedHeaders.has(normalized) || names.has(normalized)) return false;
    if (typeof header !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(header)) return false;
    names.add(normalized);
  }
  return true;
}

function isSafeRequestBody(value: unknown): value is WorkflowJsonValue {
  return isSafeWorkflowJson(value) && Buffer.byteLength(JSON.stringify(value)) <= maxHttpRequestBodyBytes;
}

export const httpRequestConfigSchema = z.strictObject({
  method: z.enum(['GET', 'POST']),
  url: z.string().max(2_048).refine(isSupportedUrl, 'Use an HTTP or HTTPS URL on the default port without credentials, query, or fragment.'),
  headers: z.custom<Record<string, string>>(areSafeHeaders, 'Request headers must use the supported names and safe values.')
    .transform(headers => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])))
    .optional(),
  requestBody: z.custom<WorkflowJsonValue>(isSafeRequestBody, 'Request body must be safe JSON of at most 16 KiB.').optional(),
  timeoutMs: z.number().int().min(1).max(maxHttpTimeoutMs).default(3_000),
}).refine(config => config.method === 'POST' || config.requestBody === undefined, {
  path: ['requestBody'],
  message: 'Request bodies are supported only for POST.',
}).superRefine(({ url, headers, requestBody }, ctx) => {
  const path = URL.parse(url)?.pathname ?? '';
  if (path.split('/').some(part => {
    try { return looksLikeCredential(decodeURIComponent(part)); }
    catch { return false; }
  })) ctx.addIssue({ code: 'custom', path: ['url'], message: 'Use a public URL without credentials in the path.' });
  if (headers && Object.values(headers).some(looksLikeCredential)) {
    ctx.addIssue({ code: 'custom', path: ['headers'], message: 'Request headers cannot contain credentials.' });
  }
  if (requestBody !== undefined && isSafeWorkflowJson(requestBody) && containsCredential(requestBody)) {
    ctx.addIssue({ code: 'custom', path: ['requestBody'], message: 'Request bodies cannot contain credential fields or values.' });
  }
}).transform(({ headers, requestBody, ...config }) => ({
  ...config,
  ...(headers !== undefined && { headers }),
  ...(requestBody !== undefined && { requestBody }),
}));

export type HttpRequestConfig = z.input<typeof httpRequestConfigSchema>;
