import type { WorkflowJson } from '../../services/workflowExecution';

const credentialNames = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'password', 'passwd', 'passphrase',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apitoken', 'sessiontoken', 'apikey',
  'secret', 'clientsecret', 'privatekey', 'secretkey', 'credential', 'credentials',
]);

export function isCredentialField(key: string) {
  return credentialNames.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

export function looksLikeCredential(value: string) {
  return /(?:^|\s)(?:Bearer|Basic)\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bhooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]+/i.test(value);
}

export function containsCredential(value: WorkflowJson): boolean {
  if (typeof value === 'string') return looksLikeCredential(value);
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsCredential);
  return Object.entries(value).some(([key, field]) => isCredentialField(key) || containsCredential(field));
}
