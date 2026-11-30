import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { checkServerIdentity } from 'node:tls';
import type { WorkflowJsonValue } from '../../db/workflow.types';
import { httpRequestConfigSchema, maxHttpRequestBodyBytes, type HttpRequestConfig } from '../../validators/http-request.schema';
import { isSafeWorkflowJson } from '../../validators/workflow-json';
import { resolvePublicDestination } from '../http/http-destination';
import { HttpRequestError } from '../http/http-request.error';

const maxResponseBytes = 64 * 1024;
const maxResponseHeaderBytes = 8 * 1024;

async function readResponse(response: http.IncomingMessage) {
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new HttpRequestError('REDIRECT');
  if (status < 200 || status > 599) throw new HttpRequestError('NETWORK');
  const encoding = response.headers['content-encoding']?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') throw new HttpRequestError('RESPONSE_FORMAT');
  if (Number(response.headers['content-length']) > maxResponseBytes) throw new HttpRequestError('RESPONSE_LIMIT');

  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxResponseBytes) throw new HttpRequestError('RESPONSE_LIMIT');
    chunks.push(chunk);
  }

  const headers: Record<string, string> = {};
  for (const name of ['content-type', 'content-language'] as const) {
    const value = response.headers[name];
    if (value && /^[\x20-\x7e]{1,256}$/.test(value)) headers[name] = value;
  }

  let body: WorkflowJsonValue = null;
  if (size > 0) {
    const contentType = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
      if (!contentType || contentType.startsWith('text/')) {
        body = text;
      } else if (contentType === 'application/json' || /^application\/[^/]+\+json$/.test(contentType)) {
        const json: unknown = JSON.parse(text);
        if (!isSafeWorkflowJson(json)) throw new HttpRequestError('RESPONSE_FORMAT');
        body = json;
      } else {
        throw new HttpRequestError('RESPONSE_FORMAT');
      }
    } catch {
      throw new HttpRequestError('RESPONSE_FORMAT');
    }
  }

  return { status, ok: status < 300, headers, body };
}

export async function executeHttpRequest(
  input: WorkflowJsonValue,
  config: HttpRequestConfig,
  workflowSignal: AbortSignal,
  workflowDeadline?: number,
): Promise<WorkflowJsonValue> {
  let parsed;
  try {
    parsed = httpRequestConfigSchema.safeParse(config);
  } catch {
    throw new HttpRequestError('CONFIGURATION');
  }
  if (!parsed.success) throw new HttpRequestError('CONFIGURATION');
  const { method, url, timeoutMs, headers, requestBody } = parsed.data;
  const deadline = Math.min(performance.now() + timeoutMs, workflowDeadline ?? Infinity);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = AbortSignal.any([workflowSignal, timeout.signal]);
  let agent: http.Agent | undefined;

  try {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw new HttpRequestError('TIMEOUT');
    const target = new URL(url);
    const body = requestBody === undefined ? undefined : JSON.stringify(requestBody);
    const size = body === undefined ? 0 : Buffer.byteLength(body);
    if (size > maxHttpRequestBodyBytes) throw new HttpRequestError('CONFIGURATION');
    const destination = await resolvePublicDestination(target, signal);
    if (performance.now() >= deadline) throw new HttpRequestError('TIMEOUT');
    signal.throwIfAborted();

    const secure = target.protocol === 'https:';
    const client = secure ? https : http;
    const directAgent = secure
      ? new https.Agent({ keepAlive: false, maxCachedSessions: 0 })
      : new http.Agent({ keepAlive: false });
    agent = directAgent;

    const result = await new Promise<Awaited<ReturnType<typeof readResponse>>>((resolve, reject) => {
      const options: https.RequestOptions = {
        // The socket receives an IP literal. The logical host is used only for HTTP and TLS.
        hostname: destination.address,
        family: destination.family,
        port: secure ? 443 : 80,
        path: target.pathname,
        method,
        headers: {
          ...headers,
          host: target.host,
          'accept-encoding': 'identity',
          ...(body !== undefined && { 'content-type': 'application/json', 'content-length': size }),
        },
        agent: directAgent,
        signal,
        maxHeaderSize: maxResponseHeaderBytes,
        ...(secure && {
          servername: isIP(destination.hostname) ? '' : destination.hostname,
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2' as const,
          checkServerIdentity: (_hostname: string, cert: Parameters<typeof checkServerIdentity>[1]) =>
            checkServerIdentity(destination.hostname, cert),
        }),
      };
      const request = client.request(options, response => {
        readResponse(response).then(resolve, error => {
          response.destroy();
          reject(error);
        });
      });
      request.once('error', reject);
      request.once('upgrade', (_response, socket) => {
        socket.destroy();
        reject(new HttpRequestError('NETWORK'));
      });
      request.end(body);
    });
    if (performance.now() >= deadline) throw new HttpRequestError('TIMEOUT');
    signal.throwIfAborted();

    return input !== null && typeof input === 'object' && !Array.isArray(input)
      ? { ...input, http: result }
      : { input, http: result };
  } catch (error) {
    if (workflowSignal.aborted) throw new HttpRequestError('ABORTED');
    if (timeout.signal.aborted || performance.now() >= deadline) throw new HttpRequestError('TIMEOUT');
    if (error instanceof HttpRequestError) throw error;
    throw new HttpRequestError('NETWORK');
  } finally {
    clearTimeout(timer);
    agent?.destroy();
  }
}
