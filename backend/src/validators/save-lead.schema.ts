import { z } from 'zod';
import { parseFieldPath } from '../mapping/field-path';
import { looksLikeCredential } from './workflow-json';

const sourcePath = z.string().min(1).max(256).refine(
  path => parseFieldPath(path).ok && !/[\r\n\u2028\u2029]/u.test(path), 'Use a valid source field path.',
);

export const saveLeadConfigSchema = z.strictObject({
  namePath: sourcePath,
  emailPath: sourcePath,
  budgetPath: sourcePath,
});

const safeLeadText = (value: string) => !looksLikeCredential(value) &&
  !/nxwh_[A-Za-z0-9_-]{43}|v[0-9]{1,3}=[0-9a-f]{64}/i.test(value);

export const leadValuesSchema = z.strictObject({
  name: z.string().max(120).trim().min(1).refine(name => !/[\p{Cc}]/u.test(name) && safeLeadText(name)),
  email: z.string().max(254).trim().pipe(z.email()).refine(safeLeadText),
  budget: z.number().finite().nonnegative(),
});

export type SaveLeadConfig = z.infer<typeof saveLeadConfigSchema>;
export type LeadValues = z.infer<typeof leadValuesSchema>;
