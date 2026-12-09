import { z } from 'zod';
import { createWorkflowSchema } from './workflow.validator';

export const maxWorkflowPromptLength = 2_000;
export const maxGeneratedNodes = 20;
export const maxGeneratedEdges = 30;
export const missingHttpUrl = 'https://configure.invalid/';
export const missingRecipient = 'recipient@example.invalid';

export const generateWorkflowSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(maxWorkflowPromptLength),
});

export const unsupportedWorkflowFeatures = {
  scheduledTrigger: 'Nexora supports manual and signed webhook triggers. Scheduled triggers are unavailable.',
  gmailOAuth: 'Nexora can send plain-text email through Resend. Gmail OAuth and inbox access are unavailable.',
  autonomousAgent: 'This endpoint generates workflow drafts. Autonomous AI agent nodes are unavailable.',
  authenticatedHttp: 'HTTP Request nodes support public endpoints without authentication credentials.',
  dynamicHttp: 'HTTP Request nodes use a fixed URL and a fixed request body. They cannot insert workflow data into the request.',
  webhookHttp: 'Webhook-triggered workflows cannot use HTTP Request nodes.',
  other: 'The requested automation requires functionality that Nexora does not support.',
} as const;

export const modelWorkflowSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('draft'),
    workflow: createWorkflowSchema.extend({ nodes: z.unknown(), edges: z.unknown() }),
  }),
  z.strictObject({
    status: z.literal('unsupported'),
    feature: z.enum(Object.keys(unsupportedWorkflowFeatures) as (keyof typeof unsupportedWorkflowFeatures)[]),
  }),
]);
