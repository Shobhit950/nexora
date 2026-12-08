import type { SendEmailConfig } from '../../services/workflowApi';
import { parseEditorFieldPath } from './fieldPath';
import { isCredentialField, looksLikeCredential } from './workflowCredentials';

export const emailSettingsLimits = { recipientPath: 256, subject: 200, text: 5_000 };

function validEmailPath(path: string) {
  const segments = parseEditorFieldPath(path);
  return segments !== undefined && !segments.some(isCredentialField);
}

function templateError(value: string, field: 'subject' | 'text') {
  const label = field === 'subject' ? 'Subject' : 'Plain-text body';
  if (!value.trim() || value.length > emailSettingsLimits[field]) {
    return label + ' must contain 1–' + emailSettingsLimits[field] + ' characters.';
  }
  const checked = field === 'text' ? value.replace(/[\n\t]/g, '') : value;
  if (/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(checked)) return label + ' contains an unsupported control character.';
  if (looksLikeCredential(value) || /\b(?:nxwh_[A-Za-z0-9_-]{43}|re_[A-Za-z0-9_-]{12,})\b|v[0-9]{1,3}=[0-9a-f]{64}/i.test(value)) {
    return 'Keep credentials out of the email templates.';
  }
  const tokens = [...value.matchAll(/\{\{([^{}]*)\}\}/g)];
  if (tokens.length > 16 || tokens.some(token => !validEmailPath(token[1].trim()))
      || /[{}]/.test(value.replace(/\{\{[^{}]*\}\}/g, ''))) {
    return label + ' can include up to 16 field placeholders such as {{name}}.';
  }
}

export function emailSettingsErrors(data: SendEmailConfig) {
  const errors: Partial<Record<keyof SendEmailConfig, string>> = {};
  if (!validEmailPath(data.recipientPath)) errors.recipientPath = 'Enter a valid recipient source path.';
  for (const field of ['subject', 'text'] as const) {
    const error = templateError(data[field], field);
    if (error) errors[field] = error;
  }
  return errors;
}
