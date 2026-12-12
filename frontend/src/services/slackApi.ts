import { api } from '../auth/api';

const path = '/api/integrations/slack';
const states = ['not-configured', 'configured', 'verified', 'needs-attention'] as const;
export type SlackStatus = {
  state: typeof states[number];
  verifiedAt: string | null;
};

function readSlackStatus(data: unknown): SlackStatus {
  if (data && typeof data === 'object' && 'state' in data && 'verifiedAt' in data) {
    const state = states.find(value => value === data.state);
    const { verifiedAt } = data;
    if (state && (verifiedAt === null || (typeof verifiedAt === 'string' && Number.isFinite(Date.parse(verifiedAt))))) {
      return { state, verifiedAt };
    }
  }
  throw new Error('Invalid Slack status response.');
}

export async function getSlackStatus(signal?: AbortSignal) {
  return readSlackStatus((await api.get<unknown>(path, { requiresAuth: true, signal })).data);
}

export async function saveSlackConnection(webhookUrl: string) {
  return readSlackStatus((await api.put<unknown>(path, { webhookUrl }, { requiresAuth: true })).data);
}

export async function sendSlackTest() {
  return readSlackStatus((await api.post<unknown>(path + '/test', undefined, { requiresAuth: true })).data);
}

export async function disconnectSlack() {
  await api.delete(path, { requiresAuth: true });
}
