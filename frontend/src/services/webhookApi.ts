import { api } from '../auth/api';

type FieldType = 'string' | 'number' | 'boolean' | 'null';
export type WebhookPolicy = { eventType: string; fields: Record<string, FieldType>; maxBodyBytes: number };
export type WebhookProvider = 'nexora' | 'tally';
export type TallyField = 'name' | 'email' | 'budget';
export type TallyFieldSelector = { by: 'key' | 'label'; value: string };
export type TallyWebhookConfig = { formId: string; mappings: Record<TallyField, TallyFieldSelector> };
type Metadata = WebhookPolicy & {
  id: string; enabled: boolean; receiverPath: string; workflowId: string;
  publicWebhookOrigin?: string;
  provider: WebhookProvider; tallyConfig: TallyWebhookConfig | null;
};
export type Registration = Metadata & {
  keys: { id: string; activeFrom: string; verifyUntil: string | null; revokedAt: string | null }[];
};
export type SigningSecret = { keyId: string; signingSecret: string };
const url = '/api/webhook-registrations';
const authenticated = { requiresAuth: true };

export async function loadWebhook(workflowId: string, signal?: AbortSignal) {
  const list = await api.get<{ items: Metadata[] }>(url, { ...authenticated, params: { workflowId }, signal });
  const item = list.data.items[0];
  if (!item) return null;
  const result = await api.get<Registration>(url + '/' + item.id, { ...authenticated, signal });
  return result.data;
}

export async function registerWebhook(workflowId: string, policy: WebhookPolicy) {
  const result = await api.post<Metadata & SigningSecret>(url, { workflowId, ...policy }, authenticated);
  return { keyId: result.data.keyId, signingSecret: result.data.signingSecret };
}

export async function registerTallyWebhook(workflowId: string, maxBodyBytes: number, tallyConfig: TallyWebhookConfig, signingSecret: string) {
  await api.post<Metadata>(url, { workflowId, provider: 'tally', maxBodyBytes, tallyConfig, signingSecret }, authenticated);
}

export async function updateWebhook(id: string, patch: Partial<WebhookPolicy & {
  enabled: boolean; tallyConfig: TallyWebhookConfig; signingSecret: string;
}>) {
  await api.patch(url + '/' + id, patch, authenticated);
}

export async function rotateWebhookKey(id: string, overlapSeconds: number) {
  const result = await api.post<SigningSecret>(url + '/' + id + '/keys', { overlapSeconds }, authenticated);
  return result.data;
}

export async function revokeWebhookKey(id: string, keyId: string) {
  await api.delete(url + '/' + id + '/keys/' + keyId, authenticated);
}

export async function deleteWebhook(id: string) {
  await api.delete(url + '/' + id, authenticated);
}
