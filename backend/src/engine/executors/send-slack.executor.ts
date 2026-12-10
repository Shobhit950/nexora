import type { WorkflowJsonValue } from '../../db/workflow.types';
import { resolveParsedField } from '../../mapping/field-path';
import { isJsonObject, validateMappingJson } from '../../mapping/mapping-json';
import { isSafeEmailText, parseEmailTemplate } from '../../validators/send-email.schema';
import { maxSlackText } from '../../validators/slack.schema';

export type SlackSender = (text: string, signal: AbortSignal) => Promise<void>;
export class SlackDeliveryError extends Error {
  constructor(message: string, readonly status = 422) { super(message); }
}

export async function executeSendSlack(input: WorkflowJsonValue, template: string, send: SlackSender | undefined, signal: AbortSignal) {
  if (!send) throw new SlackDeliveryError('Send Slack Message requires an authorized workflow.');
  signal.throwIfAborted();
  const parts = parseEmailTemplate(template, 'text');
  if (!parts || validateMappingJson(input)) throw new SlackDeliveryError('Slack message input or template is invalid.');
  let text = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      text += part;
    } else {
      const field = resolveParsedField(input, part);
      if (!field.found || !['string', 'number', 'boolean'].includes(typeof field.value)) {
        throw new SlackDeliveryError('A Slack message field is missing or is not a scalar.');
      }
      const value = String(field.value);
      if (value.length > 1_000 || !isSafeEmailText(value, 'text')) throw new SlackDeliveryError('A Slack message field is unsafe or too long.');
      text += value;
    }
  }
  if (!text.trim() || text.length > maxSlackText || !isSafeEmailText(text, 'text')) {
    throw new SlackDeliveryError('The rendered Slack message is empty, unsafe or too long.');
  }
  signal.throwIfAborted();
  await send(text, signal);
  signal.throwIfAborted();
  const output = isJsonObject(input) ? input : { input };
  let resultField = 'sendSlack';
  for (let suffix = 2; Object.hasOwn(output, resultField); suffix++) resultField = 'sendSlack' + suffix;
  return { ...output, [resultField]: { status: 'accepted' } };
}
