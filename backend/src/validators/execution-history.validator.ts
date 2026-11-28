import { z } from 'zod';
import { executionAnalyticsPeriods } from '../db/execution-history.types';
import { executionStatus } from '../db/schema';

const pageNumber = z.string().regex(/^[1-9][0-9]{0,4}$/).transform(Number);

export const executionParamsSchema = z.strictObject({ id: z.uuid() });
export const executionAnalyticsSchema = z.strictObject({ period: z.enum(executionAnalyticsPeriods).default('7d') });

export const listExecutionsSchema = z.strictObject({
  workflowId: z.uuid().optional(),
  status: z.enum(executionStatus.enumValues).optional(),
  page: pageNumber.pipe(z.number().max(10_000)).default(1),
  limit: pageNumber.pipe(z.number().max(100)).default(20),
});

export type ListExecutionsInput = z.infer<typeof listExecutionsSchema>;
