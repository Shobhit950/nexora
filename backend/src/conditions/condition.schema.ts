import { z } from 'zod';
import { validateMappingJson } from '../mapping/mapping-json';
import { fieldReferenceSchema } from '../mapping/mapping.schema';
import { conditionError, isConditionErrorCode, type ConditionError, type ConditionErrorCode } from './condition-error';

export const maxConditionConfigBytes = 16 * 1024;
export const maxGroupDepth = 5;
export const maxConditions = 50;

const equalitySchema = z.strictObject({
  field: fieldReferenceSchema,
  operator: z.enum(['equals', 'notEquals']),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});
const orderingSchema = z.strictObject({
  field: fieldReferenceSchema,
  operator: z.enum(['greaterThan', 'greaterThanOrEqual', 'lessThan', 'lessThanOrEqual']),
  value: z.number(),
});
const existenceSchema = z.strictObject({
  field: fieldReferenceSchema,
  operator: z.enum(['exists', 'notExists']),
});

export type Comparison = z.infer<typeof equalitySchema | typeof orderingSchema | typeof existenceSchema>;
export type ConditionGroup = { operator: 'AND' | 'OR'; conditions: ConditionDefinition[] };
export type ConditionDefinition = Comparison | ConditionGroup;

const definitionSchema: z.ZodType<ConditionDefinition> = z.lazy(() => z.discriminatedUnion('operator', [
  equalitySchema, orderingSchema, existenceSchema,
  z.strictObject({
    operator: z.enum(['AND', 'OR']),
    conditions: z.array(definitionSchema).min(1).max(maxConditions),
  }),
]));

function checkLimits(definition: ConditionDefinition, ctx: z.RefinementCtx): void {
  let comparisons = 0;
  function visit(current: ConditionDefinition, path: number[]): boolean {
    if ('conditions' in current) {
      if (path.length < maxGroupDepth) {
        return current.conditions.every((child, index) => visit(child, [...path, index]));
      }
    } else if (++comparisons <= maxConditions) {
      return true;
    }
    const code = 'conditions' in current ? 'GROUP_TOO_DEEP' : 'TOO_MANY_CONDITIONS';
    ctx.addIssue({
      code: 'custom', message: conditionError(code).message,
      params: { conditionCode: code }, path: path.flatMap(index => ['conditions', index]),
    });
    return false;
  }
  visit(definition, []);
}

export const conditionConfigSchema = z.unknown().superRefine((config, ctx) => {
  // Inspect before recursive parsing so Zod never reads properties on unsupported objects.
  const problem = validateMappingJson(config, maxConditionConfigBytes);
  if (!problem) return;
  const code = problem === 'size' ? 'CONFIGURATION_TOO_LARGE'
    : problem === 'depth' ? 'GROUP_TOO_DEEP' : 'INVALID_CONFIGURATION';
  ctx.addIssue({ code: 'custom', message: conditionError(code).message, params: { conditionCode: code } });
}).pipe(definitionSchema.superRefine(checkLimits));

export function conditionConfigError(issue: z.core.$ZodIssue | undefined): ConditionError {
  const path = issue?.path.filter((part): part is number => typeof part === 'number') ?? [];
  const customCode: unknown = issue?.code === 'custom'
    ? issue.params?.conditionCode ?? issue.params?.mappingCode : undefined;
  let code: ConditionErrorCode = 'INVALID_CONFIGURATION';
  if (isConditionErrorCode(customCode)) code = customCode;
  else if (issue?.path.at(-1) === 'operator') code = 'UNSUPPORTED_OPERATOR';
  else if (issue?.code === 'too_big' && issue.path.at(-1) === 'conditions') code = 'TOO_MANY_CONDITIONS';
  return conditionError(code, path);
}
