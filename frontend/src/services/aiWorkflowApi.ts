import { isAxiosError } from 'axios';
import { api, authError } from '../auth/api';

export async function generateWorkflowDraft(prompt: string, signal: AbortSignal) {
  const { data } = await api.post<unknown>('/api/ai/workflows/generate', { prompt }, {
    requiresAuth: true, signal,
    // Give the backend time to return its own provider timeout response.
    timeout: 20_000,
  });
  return data;
}

export const invalidWorkflowDraftMessage = 'Nexora returned an invalid or incomplete draft. Try generating it again.';

export function workflowGenerationError(error: unknown) {
  const fallback = 'Unable to generate a workflow draft. Try again.';
  if (!isAxiosError<{ code?: unknown }>(error)) return fallback;
  const { response, code } = error;
  switch (response?.status) {
    case 400: return authError(error, 'Check your prompt and try again.').message;
    case 401: return 'Your session expired. Sign in again to generate a draft.';
    case 422: return authError(error, 'Nexora does not support this automation. Try a different prompt.').message;
    case 429: return 'Too many generation requests. Wait a moment and try again.';
    case 502: return response.data?.code === 'INVALID_AI_GRAPH' || response.data?.code === 'INVALID_AI_RESPONSE'
      ? invalidWorkflowDraftMessage : 'The AI provider could not generate a draft. Try again shortly.';
    case 503: return 'AI generation is currently unavailable. Try again later.';
    case 504: return 'The AI provider timed out. Try again.';
    case undefined: return code === 'ECONNABORTED' || code === 'ETIMEDOUT'
      ? 'The generation request timed out. Try again.' : 'Could not reach Nexora. Check your connection and try again.';
    default: return fallback;
  }
}
