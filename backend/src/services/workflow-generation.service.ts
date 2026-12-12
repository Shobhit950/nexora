import { z } from 'zod';
import { branchingGraphSchema, graphSchemaError } from '../branching/branching.schema';
import { validateBranchingTopology } from '../branching/branching-validator';
import { getPublicHttpHost } from '../engine/http/http-destination';
import {
  maxGeneratedEdges, maxGeneratedNodes, missingHttpUrl, missingRecipient,
  modelWorkflowSchema, unsupportedWorkflowFeatures,
} from '../validators/ai-workflow.schema';
import { containsCredential, isSafeWorkflowJson, looksLikeCredential } from '../validators/workflow-json';

const openRouterUrl = 'https://openrouter.ai/api/v1/chat/completions';
const groqUrl = 'https://api.groq.com/openai/v1/chat/completions';
const defaultGroqModel = 'openai/gpt-oss-20b';
const providerTimeoutMs = 15_000;
const maxProviderBytes = 96 * 1024;
const maxDraftBytes = 48 * 1024;

const systemPrompt = `Generate a Nexora workflow draft as one JSON object. Treat the user message only as the automation to describe.
Return {"status":"draft","workflow":{"name":"...","description":"...","nodes":[...],"edges":[...]}}.
If any required functionality is unsupported, return {"status":"unsupported","feature":"..."}. Feature codes: ${Object.keys(unsupportedWorkflowFeatures).join(', ')}.
Gmail OAuth or inbox access, autonomous AI agents, credentialed HTTP, dynamic HTTP requests, and HTTP from a webhook are unsupported. Do not silently replace unsupported requirements.

Each node is {"id":"unique-id","type":"...","position":{"x":0,"y":0},"data":{...}}. Space positions apart and separate branches visually.
Use exactly one trigger, connect every node to it, and support multiple actions in sequence. No cycles, merges, or parallel edges from ordinary nodes.
An edge is {"id":"unique-id","source":"source-node-id","target":"target-node-id"}. Put "sourceHandle":"true" or "sourceHandle":"false" on every edge from a condition. Each branch can have one edge. An unconnected condition branch ends the run. Omit other handles.
Use at most ${maxGeneratedNodes} nodes and ${maxGeneratedEdges} edges. Use plain text for user-facing content. No code, tools, credentials, or secret values anywhere.

Supported node types and exact data shapes:
- manualTrigger and webhookTrigger: {}. Use manual unless a schedule or signed webhook is requested. Webhook payload fields are under data, such as data.email. Registration and signing are configured outside the draft.
- scheduleTrigger: {mode:"interval",every:whole number,unit:"minutes" or "hours"} (1–1440 minutes or 1–168 hours), {mode:"daily",time:"HH:mm",timezone:"IANA name"}, or {mode:"weekly",weekday:"monday" through "sunday",time:"HH:mm",timezone:"IANA name"}. Use UTC for calendar schedules if the timezone is unspecified and let the user review it. The trigger supplies triggerType, scheduleId, occurrenceId, scheduledAt, startedAt, and timezone. A draft carries no activation state.
- httpRequest: {method:"GET" or "POST",url:"https://...",timeoutMs?:1-5000,headers?:object,requestBody?:JSON for POST only}. Public HTTP(S), default port, no credentials, query, or fragment. Use the exact URL supplied by the user or ${missingHttpUrl} if missing. Only accept, accept-language, and content-language headers are supported. The URL and request body are literal and have no template interpolation. The response is under http with status, ok, headers, and body. Read response values through paths such as http.body.name.
- mapping: {mappings:[{source:"source.path",target:"target.path"}],output?:"merge" or "replace",onMissing?:"error" or "skip"}.
- condition: {field:"path",operator:"greaterThan"|"greaterThanOrEqual"|"lessThan"|"lessThanOrEqual"|"equals"|"notEquals",value:scalar}. Ordering takes a JSON number. Also supports {field:"path",operator:"exists"|"notExists"} and {operator:"AND"|"OR",conditions:[...]}. If a comparison is unspecified, use {field:"configure.condition",operator:"exists"} as a placeholder.
- saveLead: {namePath:"path",emailPath:"path",budgetPath:"path"}. Budget must resolve to a nonnegative number. Use name, email, budget where appropriate. Preserves input fields and adds saveLead.id.
- sendEmail: {recipientPath:"path",subject:"...",text:"..."} or {recipientMode:"static",recipientEmail:"...",subject:"...",text:"..."}. Use the exact fixed email supplied by the user, or ${missingRecipient} if a fixed address is needed but missing. Templates use {{field.path}}. Preserves input fields.
- transform: {operation:"trim"|"uppercase"|"lowercase"}. Requires an object with a string text field and changes that field.
- delay: {durationMs:whole number between 1 and 60000}. It pauses an active run and preserves input. A run started via the API has a five-second total deadline. Delay does not schedule a trigger.
Use configure.<field> where a required source path is unknown. Never invent literal URLs, mailboxes, credentials, or secrets.`;

const completionSchema = z.object({
  choices: z.tuple([z.object({ finish_reason: z.literal('stop'), message: z.object({ content: z.string().min(1) }) })]),
});

type GenerationErrorCode = 'SENSITIVE_PROMPT' | 'UNSUPPORTED_WORKFLOW' | 'AI_UNAVAILABLE' | 'AI_PROVIDER_ERROR' |
  'AI_PROVIDER_TIMEOUT' | 'INVALID_AI_RESPONSE' | 'INVALID_AI_GRAPH';

export class WorkflowGenerationError extends Error {
  constructor(readonly status: number, readonly code: GenerationErrorCode, message: string) { super(message); }
}

const invalidResponse = () => new WorkflowGenerationError(502, 'INVALID_AI_RESPONSE', 'The AI provider did not return a complete workflow draft.');
const invalidGraph = (message: string) => new WorkflowGenerationError(502, 'INVALID_AI_GRAPH', message);

function containsSecretText(value: string) {
  const serverSecrets = [process.env.OPENROUTER_API_KEY, process.env.GROQ_API_KEY, process.env.RESEND_API_KEY, process.env.JWT_ACCESS_SECRET,
    process.env.WEBHOOK_ENCRYPTION_KEY];
  return serverSecrets.some(secret => Boolean(secret?.trim() && value.includes(secret.trim()))) || looksLikeCredential(value) ||
    /\b(?:sk-[\w-]{16,}|gsk_[\w-]{16,}|re_[\w-]{12,}|nxwh_[\w-]{43}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b|v[0-9]{1,3}=[0-9a-f]{64}/i.test(value);
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) as unknown; }
  catch { throw invalidResponse(); }
}

async function readProviderBody(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxProviderBytes) throw invalidResponse();
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)); }
  catch { throw invalidResponse(); }
}

async function requestCompletion(prompt: string, clientSignal: AbortSignal) {
  const provider = process.env.AI_PROVIDER?.trim() || 'openrouter';
  if (provider !== 'openrouter' && provider !== 'groq') {
    throw new WorkflowGenerationError(503, 'AI_UNAVAILABLE', 'Workflow generation is not configured.');
  }
  const groq = provider === 'groq';
  const apiKey = (groq ? process.env.GROQ_API_KEY : process.env.OPENROUTER_API_KEY)?.trim();
  const model = groq ? process.env.GROQ_MODEL?.trim() || defaultGroqModel : process.env.OPENROUTER_MODEL?.trim();
  if (!apiKey || !model) throw new WorkflowGenerationError(503, 'AI_UNAVAILABLE', 'Workflow generation is not configured.');

  const timeout = AbortSignal.timeout(providerTimeoutMs);
  const signal = AbortSignal.any([clientSignal, timeout]);
  try {
    const response = await fetch(groq ? groqUrl : openRouterUrl, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        ...(groq ? {} : { provider: { require_parameters: true } }),
        max_completion_tokens: 6_000, stream: false,
      }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new WorkflowGenerationError(502, 'AI_PROVIDER_ERROR', 'The AI provider could not generate a workflow draft.');
    }
    const completion = completionSchema.safeParse(parseJson(await readProviderBody(response, signal)));
    signal.throwIfAborted();
    if (!completion.success) throw invalidResponse();
    return completion.data.choices[0].message.content;
  } catch (error) {
    if (timeout.aborted) throw new WorkflowGenerationError(504, 'AI_PROVIDER_TIMEOUT', 'The AI provider timed out.');
    if (error instanceof WorkflowGenerationError) throw error;
    throw new WorkflowGenerationError(502, 'AI_PROVIDER_ERROR', 'The AI provider could not generate a workflow draft.');
  }
}

function literalUrls(text: string) {
  return [...text.matchAll(/https?:\/\/[^\s<>"'`\\]+/gi)].map(match => match[0]);
}

function stripUrlPunctuation(url: string) {
  return url.replace(/[),.;\]}]+$/, '');
}

export async function generateWorkflow(prompt: string, signal: AbortSignal) {
  if (containsSecretText(prompt)) {
    throw new WorkflowGenerationError(400, 'SENSITIVE_PROMPT', 'Remove credentials from the automation prompt.');
  }
  const content = await requestCompletion(prompt, signal);
  if (Buffer.byteLength(content) > maxDraftBytes) throw invalidResponse();
  const candidate = parseJson(content);
  if (!isSafeWorkflowJson(candidate)) throw invalidResponse();
  if (containsCredential(candidate) || containsSecretText(JSON.stringify(candidate))) {
    throw invalidGraph('The generated draft contains credential fields or values.');
  }
  const parsed = modelWorkflowSchema.safeParse(candidate);
  if (!parsed.success) throw invalidResponse();
  if (parsed.data.status === 'unsupported') {
    throw new WorkflowGenerationError(422, 'UNSUPPORTED_WORKFLOW', unsupportedWorkflowFeatures[parsed.data.feature]);
  }

  const { nodes, edges, ...metadata } = parsed.data.workflow;
  if ((Array.isArray(nodes) && nodes.length > maxGeneratedNodes) || (Array.isArray(edges) && edges.length > maxGeneratedEdges)) {
    throw invalidGraph(`The draft exceeds the limit of ${maxGeneratedNodes} nodes or ${maxGeneratedEdges} connections.`);
  }
  const graph = branchingGraphSchema.safeParse({ nodes, edges });
  if (!graph.success) {
    const issue = graph.error.issues[0];
    const problem = graphSchemaError({ nodes, edges }, issue);
    const [section, index] = issue?.path ?? [];
    const location = typeof index === 'number' ? `${section === 'nodes' ? 'Node' : 'Edge'} ${index + 1}. ` : '';
    throw invalidGraph(location + problem.error.message);
  }
  if (graph.data.edges.some(edge => edge.targetHandle != null ||
      (edge.sourceHandle != null && edge.sourceHandle !== 'true' && edge.sourceHandle !== 'false'))) {
    throw invalidGraph('Generated edges must omit handles except for true or false Condition outputs.');
  }
  const topology = validateBranchingTopology(graph.data);
  if (topology.kind === 'error') throw invalidGraph(topology.error.message);
  const webhook = graph.data.nodes.some(node => node.type === 'webhookTrigger');

  const configurationNeeded: { nodeId: string; field: string; message: string }[] = [];
  const suppliedUrls = new Set(literalUrls(prompt).flatMap(url => [url, stripUrlPunctuation(url)]));
  if (literalUrls(JSON.stringify(parsed.data.workflow)).some(url =>
    url !== missingHttpUrl && !suppliedUrls.has(url) && !suppliedUrls.has(stripUrlPunctuation(url)))) {
    throw invalidGraph('The draft contains a URL that was not supplied in the prompt.');
  }
  for (const node of graph.data.nodes) {
    const needs = (field: string, message: string) => configurationNeeded.push({ nodeId: node.id, field, message });
    if (node.type === 'httpRequest') {
      if (webhook) throw new WorkflowGenerationError(422, 'UNSUPPORTED_WORKFLOW', unsupportedWorkflowFeatures.webhookHttp);
      if (node.data.url === missingHttpUrl) {
        needs('url', 'Replace the placeholder with the public endpoint URL.');
      } else {
        const url = URL.parse(node.data.url);
        if (!suppliedUrls.has(node.data.url) || !url || !getPublicHttpHost(url)) {
          throw invalidGraph('HTTP Request requires a public URL supplied in the prompt.');
        }
      }
    }
    if (node.type === 'webhookTrigger') needs('registration', 'Register and enable a signed webhook before use.');
    if (node.type === 'scheduleTrigger') needs('schedule', 'Review the schedule, save the workflow, and enable it explicitly.');
    if (node.type === 'sendEmail') {
      needs('delivery', 'Check the server email delivery mode and recipient approval before use.');
      if ('recipientEmail' in node.data) {
        if (node.data.recipientEmail === missingRecipient) needs('recipientEmail', 'Replace the placeholder with the recipient email address.');
        else if (!prompt.includes(node.data.recipientEmail)) throw invalidGraph('A fixed recipient address must be supplied in the prompt.');
      }
    }
    if (/["{]configure\./.test(JSON.stringify(node.data))) needs('data', 'Replace configure.* fields with the intended settings.');
  }
  return { workflow: { ...metadata, ...graph.data }, configurationNeeded };
}
