import { z } from 'zod';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { parseFieldPath, type FieldResolution } from './field-path';
import { mappingError, mappingErrorSchema, type MappingError } from './mapping-error';
import { isJsonObject, validateMappingJson, type MappingJsonObject } from './mapping-json';

export const maxMappingRules = 50;
export const maxMappingConfigurationBytes = 32 * 1024;

function pathSchema(target = false) {
  return z.string().superRefine((path, ctx) => {
    const result = parseFieldPath(path, target);
    if (!result.ok) {
      ctx.addIssue({ code: 'custom', message: result.error.message, params: { mappingCode: result.error.code } });
    }
  });
}

export const fieldReferenceSchema = pathSchema();
export const targetFieldReferenceSchema = pathSchema(true);
export const mappingRuleSchema = z.strictObject({
  source: fieldReferenceSchema,
  target: targetFieldReferenceSchema,
});
export const mappingConfigSchema = z.strictObject({
  mappings: z.array(mappingRuleSchema).min(1).max(maxMappingRules),
  output: z.enum(['merge', 'replace']).default('merge'),
  onMissing: z.enum(['error', 'skip']).default('error'),
}).superRefine(({ mappings }, ctx) => {
  const targets = new Set<string>();
  for (const [ruleIndex, { target }] of mappings.entries()) {
    if (targets.has(target)) {
      const error = mappingError('DUPLICATE_TARGET');
      ctx.addIssue({ code: 'custom', path: ['mappings', ruleIndex, 'target'], message: error.message, params: { mappingCode: error.code } });
    }
    targets.add(target);
  }
  for (const [ruleIndex, { target }] of mappings.entries()) {
    for (let dot = target.indexOf('.'); dot !== -1; dot = target.indexOf('.', dot + 1)) {
      if (targets.has(target.slice(0, dot))) {
        const error = mappingError('TARGET_CONFLICT');
        ctx.addIssue({ code: 'custom', path: ['mappings', ruleIndex, 'target'], message: error.message, params: { mappingCode: error.code } });
        break;
      }
    }
  }
});

export type FieldReference = z.infer<typeof fieldReferenceSchema>;
export type MappingRule = z.infer<typeof mappingRuleSchema>;
export type MappingConfig = z.input<typeof mappingConfigSchema>;
export type ParsedMappingConfig = z.output<typeof mappingConfigSchema>;

const jsonValueSchema = z.custom<WorkflowJsonValue>(value => validateMappingJson(value) === undefined);
const jsonObjectSchema = jsonValueSchema.refine((value): value is MappingJsonObject => isJsonObject(value));
const failureSchema = z.strictObject({ ok: z.literal(false), error: mappingErrorSchema });

export const fieldResolutionSchema = z.union([
  z.strictObject({ ok: z.literal(true), found: z.literal(true), value: jsonValueSchema }),
  z.strictObject({ ok: z.literal(true), found: z.literal(false) }),
  failureSchema,
]) satisfies z.ZodType<FieldResolution>;

export const mappingResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), output: jsonObjectSchema }),
  failureSchema,
]);
export type MappingResult = z.infer<typeof mappingResultSchema>;

export function mappingConfigError(issue: z.core.$ZodIssue | undefined): MappingError {
  if (issue?.code === 'too_big' && issue.path.length === 1 && issue.path[0] === 'mappings') {
    return mappingError('TOO_MANY_MAPPINGS');
  }
  const code = mappingErrorSchema.shape.code.safeParse(issue?.code === 'custom' ? issue.params?.mappingCode : undefined);
  const [, index, field] = issue?.path ?? [];
  return mappingError(code.success ? code.data : 'INVALID_CONFIGURATION', {
    ...(typeof index === 'number' && { ruleIndex: index }),
    ...((field === 'source' || field === 'target') && { field }),
  });
}
