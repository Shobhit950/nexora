import { z } from 'zod';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { isSafeWorkflowJson, looksLikeSlackWebhook } from './workflow-json';

export const runWorkflowSchema = z.strictObject({
  input: z.custom<WorkflowJsonValue>(value => isSafeWorkflowJson(value) && !looksLikeSlackWebhook(JSON.stringify(value))),
});
