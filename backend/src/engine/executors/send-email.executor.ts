import { performance } from 'node:perf_hooks';
import type { WorkflowJsonValue } from '../../db/workflow.types';
import { resolveParsedField } from '../../mapping/field-path';
import { isJsonObject, validateMappingJson } from '../../mapping/mapping-json';
import {
  emailAddressSchema, emailTextLimits, isSafeEmailText, parseEmailPath, parseEmailTemplate,
  type EmailTextKind, type SendEmailConfig,
} from '../../validators/send-email.schema';

export type EmailMessage = { to: string; subject: string; text: string };
export type EmailSender = (message: EmailMessage, nodeId: string, signal: AbortSignal) => Promise<void>;

export class SendEmailError extends Error {}

function render(template: string, kind: EmailTextKind, input: WorkflowJsonValue) {
  const parts = parseEmailTemplate(template, kind);
  if (!parts) throw new SendEmailError('Send Email has an invalid template.');
  let rendered = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      rendered += part;
      continue;
    }
    const field = resolveParsedField(input, part);
    if (!field.found || !['string', 'number', 'boolean'].includes(typeof field.value)) {
      throw new SendEmailError('Send Email could not resolve a template field to a string, number, or boolean.');
    }
    const value = String(field.value);
    if (value.length > 1_000 || !isSafeEmailText(value, kind)) {
      throw new SendEmailError('Send Email encountered an unsafe or oversized template value.');
    }
    rendered += value;
  }
  if (!rendered.trim() || rendered.length > emailTextLimits[kind] || !isSafeEmailText(rendered, kind)) {
    throw new SendEmailError('Send Email rendered an empty, unsafe, or oversized message.');
  }
  return rendered;
}

export async function executeSendEmail(
  input: WorkflowJsonValue, config: SendEmailConfig, nodeId: string, send: EmailSender | undefined,
  signal: AbortSignal, deadline: number | undefined,
) {
  if (!send) throw new SendEmailError('Send Email requires an authorized workflow.');
  signal.throwIfAborted();
  if (validateMappingJson(input)) throw new SendEmailError('Send Email requires safe JSON input within the workflow size limits.');

  let to: string;
  if ('recipientEmail' in config) {
    to = config.recipientEmail;
  } else {
    const path = parseEmailPath(config.recipientPath);
    const recipient = path && resolveParsedField(input, path);
    const address = emailAddressSchema.safeParse(recipient?.found ? recipient.value : undefined);
    if (!address.success) throw new SendEmailError('Send Email requires a valid recipient address.');
    to = address.data;
  }
  const subject = render(config.subject, 'subject', input);
  const text = render(config.text, 'text', input);

  signal.throwIfAborted();
  if (deadline !== undefined && performance.now() >= deadline) throw new SendEmailError('Send Email timed out.');
  await send({ to, subject, text }, nodeId, signal);
  signal.throwIfAborted();

  const output = isJsonObject(input) ? input : { input };
  let resultField = 'sendEmail';
  for (let suffix = 2; Object.hasOwn(output, resultField); suffix++) resultField = 'sendEmail' + suffix;
  return { ...output, [resultField]: { status: 'accepted' } };
}
