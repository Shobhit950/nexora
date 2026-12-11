import { z } from 'zod';
import { conditionConfigSchema } from '../conditions/condition.schema';
import type { WorkflowEdge } from '../db/workflow.types';
import { validateMappingJson } from '../mapping/mapping-json';
import { mappingConfigSchema, maxMappingConfigurationBytes, type MappingConfig } from '../mapping/mapping.schema';
import { scheduleConfigSchema } from '../scheduling/schedule-config';
import { httpRequestConfigSchema } from './http-request.schema';
import { saveLeadConfigSchema } from './save-lead.schema';
import { sendEmailConfigSchema } from './send-email.schema';
import { sendSlackConfigSchema } from './slack.schema';

const graphId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/);
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const nodeFields = {
  id: graphId,
  position: z.strictObject({ x: coordinate, y: coordinate }),
};

export const conditionNodeSchema = z.strictObject({ ...nodeFields, type: z.literal('condition'), data: conditionConfigSchema });
const mappingNodeSchema = z.strictObject({
  ...nodeFields,
  type: z.literal('mapping'),
  data: z.custom<MappingConfig>(value => validateMappingJson(value, maxMappingConfigurationBytes) === undefined,
    'Mapping configuration must be safe JSON of at most 32 KiB.').pipe(mappingConfigSchema),
});

// Only allow specific non-secret settings. New node types need an explicit schema.
const nodeSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...nodeFields, type: z.literal('manualTrigger'), data: z.strictObject({}) }),
  z.strictObject({ ...nodeFields, type: z.literal('scheduleTrigger'), data: scheduleConfigSchema }),
  z.strictObject({
    ...nodeFields,
    type: z.literal('transform'),
    data: z.strictObject({ operation: z.enum(['trim', 'uppercase', 'lowercase']) }),
  }),
  z.strictObject({
    ...nodeFields,
    type: z.literal('delay'),
    data: z.strictObject({ durationMs: z.number().int().min(1).max(60_000) }),
  }),
  mappingNodeSchema,
  conditionNodeSchema,
  z.strictObject({ ...nodeFields, type: z.literal('saveLead'), data: saveLeadConfigSchema }),
  z.strictObject({ ...nodeFields, type: z.literal('sendEmail'), data: sendEmailConfigSchema }),
  z.strictObject({ ...nodeFields, type: z.literal('sendSlack'), data: sendSlackConfigSchema }),
]);

const edgeSchema = z.strictObject({
  id: graphId,
  source: graphId,
  target: graphId,
  sourceHandle: graphId.nullable().optional(),
  targetHandle: graphId.nullable().optional(),
  type: z.enum(['default', 'straight', 'step', 'smoothstep']).optional(),
}).transform(({ sourceHandle, targetHandle, type, ...edge }): WorkflowEdge => ({
  ...edge,
  ...(sourceHandle !== undefined && { sourceHandle }),
  ...(targetHandle !== undefined && { targetHandle }),
  ...(type !== undefined && { type }),
}));

export const workflowNodesSchema = z.array(nodeSchema).max(100);
export const workflowEdgesSchema = z.array(edgeSchema).max(200);
export type ConfiguredWorkflowNode = z.infer<typeof nodeSchema>;

// Saved workflows accept this allowlist. The engine still requires an explicit HTTP opt-in.
const executableNodeSchema = z.discriminatedUnion('type', [
  ...nodeSchema.options,
  z.strictObject({ ...nodeFields, type: z.literal('httpRequest'), data: httpRequestConfigSchema }),
]);

export const executableWorkflowNodesSchema = z.array(executableNodeSchema).max(100);
export type ExecutableWorkflowNode = z.infer<typeof executableNodeSchema>;

export const webhookTriggerNodeSchema = z.strictObject({
  ...nodeFields,
  type: z.literal('webhookTrigger'),
  data: z.strictObject({}),
});
export type WebhookTriggerNode = z.infer<typeof webhookTriggerNodeSchema>;
export const savedWorkflowNodesSchema = z.array(z.discriminatedUnion('type', [
  ...executableNodeSchema.options, webhookTriggerNodeSchema,
])).max(100);

// Webhook execution deliberately excludes HTTP Request nodes.
export const webhookWorkflowNodesSchema = z.array(z.discriminatedUnion('type', [
  ...nodeSchema.options, webhookTriggerNodeSchema,
])).max(100);
export type EngineWorkflowNode = ExecutableWorkflowNode | WebhookTriggerNode;
