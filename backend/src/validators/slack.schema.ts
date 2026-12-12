import { z } from 'zod';
import { parseEmailTemplate } from './send-email.schema';

export const maxSlackText = 3_000;
export const slackWebhookUrl = z.string().max(320).regex(
  /^https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,31}\/B[A-Z0-9]{8,31}\/[A-Za-z0-9_-]{16,128}$/u,
  'Enter a Slack Incoming Webhook URL.',
).refine(value => !/\s/u.test(value), 'Enter a Slack Incoming Webhook URL.');

export const slackConnectionSchema = z.strictObject({ webhookUrl: slackWebhookUrl });
export const sendSlackConfigSchema = z.strictObject({
  text: z.string().max(maxSlackText).refine(text => Boolean(parseEmailTemplate(text, 'text')),
    'Use plain text with up to 16 valid field placeholders.'),
});
