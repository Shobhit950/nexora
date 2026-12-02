import type { WorkflowJsonValue } from '../db/workflow.types';
import { mappingInputError, parseFieldPath, resolveParsedField } from './field-path';
import { mappingError } from './mapping-error';
import { isJsonObject, validateMappingJson, type MappingJsonObject } from './mapping-json';
import { mappingConfigError, mappingConfigSchema, maxMappingConfigurationBytes, type MappingResult } from './mapping.schema';

function writeOwn(object: MappingJsonObject, key: string, value: WorkflowJsonValue): void {
  Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Copy each existing parent before changing it, even if the input shares references. */
function assignField(output: MappingJsonObject, target: string, value: WorkflowJsonValue): boolean {
  const segments = target.split('.');
  let parent = output;
  for (const [index, key] of segments.entries()) {
    if (index === segments.length - 1) {
      writeOwn(parent, key, value);
      return true;
    }
    const existing = Object.getOwnPropertyDescriptor(parent, key)?.value as WorkflowJsonValue | undefined;
    if (existing !== undefined && !isJsonObject(existing)) return false;
    const next = { ...existing };
    writeOwn(parent, key, next);
    parent = next;
  }
  return false;
}

export function mapFields(input: unknown, config: unknown): MappingResult {
  const configProblem = validateMappingJson(config, maxMappingConfigurationBytes);
  if (configProblem) {
    return { ok: false, error: mappingError(configProblem === 'size' ? 'CONFIGURATION_TOO_LARGE' : 'INVALID_CONFIGURATION') };
  }
  const parsed = mappingConfigSchema.safeParse(config);
  if (!parsed.success) return { ok: false, error: mappingConfigError(parsed.error.issues[0]) };

  const inputProblem = validateMappingJson(input);
  if (inputProblem) return { ok: false, error: mappingInputError(inputProblem) };
  const sourceInput = input as WorkflowJsonValue;
  const { mappings, onMissing, output: mode } = parsed.data;
  if (mode === 'merge' && !isJsonObject(sourceInput)) {
    return { ok: false, error: mappingError('MERGE_REQUIRES_OBJECT') };
  }

  const output: MappingJsonObject = mode === 'merge' ? { ...(sourceInput as MappingJsonObject) } : {};
  for (const [ruleIndex, { source, target }] of mappings.entries()) {
    const path = parseFieldPath(source);
    if (!path.ok) return { ok: false, error: { ...path.error, ruleIndex, field: 'source' } };
    const field = resolveParsedField(sourceInput, path.segments);
    if (!field.found) {
      if (onMissing === 'skip') continue;
      return { ok: false, error: mappingError('MISSING_SOURCE', { ruleIndex, field: 'source' }) };
    }
    if (!assignField(output, target, field.value)) {
      return { ok: false, error: mappingError('TARGET_CONFLICT', { ruleIndex, field: 'target' }) };
    }
  }

  const outputProblem = validateMappingJson(output);
  if (outputProblem) {
    const code = outputProblem === 'depth' ? 'OUTPUT_TOO_DEEP'
      : outputProblem === 'size' ? 'OUTPUT_TOO_LARGE' : 'TARGET_CONFLICT';
    return { ok: false, error: mappingError(code) };
  }
  return { ok: true, output: structuredClone(output) };
}
