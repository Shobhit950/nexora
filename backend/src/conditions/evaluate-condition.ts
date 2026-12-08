import { resolveField } from '../mapping/field-path';
import { conditionError, isConditionErrorCode, type ConditionError } from './condition-error';
import { conditionConfigError, conditionConfigSchema, type Comparison, type ConditionDefinition } from './condition.schema';

export type ConditionResult = { result: boolean } | { error: ConditionError };

function compare(input: unknown, comparison: Comparison, path: number[]): ConditionResult {
  const field = resolveField(input, comparison.field);
  if (!field.ok) {
    const code = isConditionErrorCode(field.error.code) ? field.error.code : 'INVALID_INPUT';
    return { error: conditionError(code, path) };
  }
  if (comparison.operator === 'exists') return { result: field.found };
  if (comparison.operator === 'notExists') return { result: !field.found };
  if (!field.found) return { error: conditionError('MISSING_FIELD', path) };

  const actual = field.value;
  if (comparison.operator === 'equals' || comparison.operator === 'notEquals') {
    const expected = comparison.value;
    const sameType = expected === null ? actual === null : typeof actual === typeof expected;
    if (!sameType) return { error: conditionError('TYPE_MISMATCH', path) };
    const equal = actual === expected;
    return { result: comparison.operator === 'equals' ? equal : !equal };
  }

  if (typeof actual !== 'number') return { error: conditionError('TYPE_MISMATCH', path) };
  switch (comparison.operator) {
    case 'greaterThan': return { result: actual > comparison.value };
    case 'greaterThanOrEqual': return { result: actual >= comparison.value };
    case 'lessThan': return { result: actual < comparison.value };
    case 'lessThanOrEqual': return { result: actual <= comparison.value };
  }
}

function evaluate(input: unknown, definition: ConditionDefinition, path: number[]): ConditionResult {
  if (!('conditions' in definition)) return compare(input, definition, path);

  const all = definition.operator === 'AND';
  let result = all;
  for (const [index, child] of definition.conditions.entries()) {
    const evaluated = evaluate(input, child, [...path, index]);
    if ('error' in evaluated) return evaluated;
    result = all ? result && evaluated.result : result || evaluated.result;
  }
  return { result };
}

/** Evaluate a standalone JSON condition without changing the original workflow value. */
export function evaluateCondition(input: unknown, config: unknown): ConditionResult {
  const parsed = conditionConfigSchema.safeParse(config);
  if (!parsed.success) return { error: conditionConfigError(parsed.error.issues[0]) };
  return evaluate(input, parsed.data, []);
}
