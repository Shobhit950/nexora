import { httpHeaderNames, type HttpRequestConfig } from '../../services/workflowApi';
import type { WorkflowJson } from '../../services/workflowExecution';
import { workflowJsonProblem } from './executionPresentation';

export type HttpRequestDraft = Omit<HttpRequestConfig, 'headers' | 'requestBody' | 'timeoutMs'> & {
  headers: NonNullable<HttpRequestConfig['headers']>;
  requestBody: string;
  timeoutMs: string;
};

export function hydrateHttpRequest(data: HttpRequestConfig): HttpRequestDraft {
  return {
    method: data.method,
    url: data.url,
    headers: data.headers ?? {},
    requestBody: data.requestBody === undefined ? '' : JSON.stringify(data.requestBody, null, 2),
    timeoutMs: String(data.timeoutMs ?? 3000),
  };
}

// Local feedback mirrors the server's static configuration checks. Destination checks run on the server.
const credentialNames = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'password', 'passwd', 'passphrase',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apitoken', 'sessiontoken', 'apikey',
  'secret', 'clientsecret', 'privatekey', 'secretkey', 'credential', 'credentials',
]);

function looksLikeCredential(value: string) {
  return /(?:^|\s)(?:Bearer|Basic)\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value);
}

function containsCredential(value: WorkflowJson): boolean {
  if (typeof value === 'string') return looksLikeCredential(value);
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsCredential);
  return Object.entries(value).some(([key, field]) =>
    credentialNames.has(key.toLowerCase().replace(/[^a-z0-9]/g, '')) || containsCredential(field));
}

export function prepareHttpRequest(draft: HttpRequestDraft) {
  const errors: Partial<Record<'url' | 'headers' | 'requestBody' | 'timeoutMs', string>> = {};
  const url = draft.url.trim();
  const parsed = URL.parse(url);
  if (url.length > 2048 || !/^https?:\/\/[^/]+/i.test(url) || /[\s\p{Cc}\\?#]/u.test(url)
      || url.slice(url.indexOf('//') + 2).split('/')[0]?.includes('@')
      || !parsed || parsed.port) {
    errors.url = 'Enter an HTTP or HTTPS URL on the default port without credentials, a query, or a fragment.';
  } else if (parsed.pathname.split('/').some(part => {
    try { return looksLikeCredential(decodeURIComponent(part)); }
    catch { return false; }
  })) {
    errors.url = 'Keep credentials out of the URL path.';
  }

  const headers: HttpRequestDraft['headers'] = {};
  for (const name of httpHeaderNames) {
    const value = draft.headers[name];
    if (!value) continue;
    if (!/^[\x20-\x7e]{1,256}$/.test(value) || looksLikeCredential(value)) {
      errors.headers = 'Use 1–256 printable ASCII characters per header and leave out credentials.';
    }
    headers[name] = value;
  }

  let requestBody: WorkflowJson | undefined;
  if (draft.method === 'POST' && draft.requestBody.trim()) {
    try {
      requestBody = JSON.parse(draft.requestBody) as WorkflowJson;
      errors.requestBody = workflowJsonProblem(requestBody);
      if (!errors.requestBody && containsCredential(requestBody)) errors.requestBody = 'Keep credential fields and values out of the request body.';
      if (!errors.requestBody && new TextEncoder().encode(JSON.stringify(requestBody)).length > 16 * 1024) {
        errors.requestBody = 'The JSON body must fit within 16 KiB.';
      }
    } catch {
      errors.requestBody = 'Enter valid JSON or leave the body blank.';
    }
  }

  const timeoutMs = Number(draft.timeoutMs);
  if (!/^\d+$/.test(draft.timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) {
    errors.timeoutMs = 'Enter a whole number from 1 to 5,000.';
  }

  const config: HttpRequestConfig | undefined = Object.values(errors).some(Boolean) ? undefined : {
    method: draft.method, url, ...(Object.keys(headers).length > 0 && { headers }),
    ...(requestBody !== undefined && { requestBody }), timeoutMs,
  };
  return { config, errors };
}
