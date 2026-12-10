import type { WorkflowJsonValue } from '../db/workflow.types';

const maxInputDepth = 24;
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
const credentialNames = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'password', 'passwd', 'passphrase',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apitoken', 'sessiontoken', 'apikey',
  'secret', 'clientsecret', 'privatekey', 'secretkey', 'credential', 'credentials',
]);

export function isSafeWorkflowJson(value: unknown, depth = 0): value is WorkflowJsonValue {
  if (depth > maxInputDepth) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(entry => isSafeWorkflowJson(entry, depth + 1));
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;

  return Object.entries(value).every(([key, entry]) => !unsafeKeys.has(key) && isSafeWorkflowJson(entry, depth + 1));
}

export function looksLikeSlackWebhook(value: string): boolean {
  return /\bhooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]+/i.test(value);
}

export function looksLikeCredential(value: string): boolean {
  return looksLikeSlackWebhook(value) ||
    /(?:^|\s)(?:Bearer|Basic)\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value);
}

export function containsCredential(value: WorkflowJsonValue): boolean {
  if (typeof value === 'string') return looksLikeCredential(value);
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsCredential);
  return Object.entries(value).some(([key, entry]) =>
    credentialNames.has(key.toLowerCase().replace(/[^a-z0-9]/g, '')) || containsCredential(entry));
}
