import { mappingError, type MappingError } from './mapping-error';
import { maxMappingJsonDepth, validateMappingJson, type JsonProblem } from './mapping-json';
import type { WorkflowJsonValue } from '../db/workflow.types';

const property = '[A-Za-z_][A-Za-z0-9_-]*';
const index = '\\[(?:0|[1-9][0-9]{0,9})\\]';
const fieldPath = new RegExp(`^(?:${property}|${index})(?:\\.${property}|${index})*$`);
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
const maxPathLength = 256;
const maxArrayIndex = 4_294_967_294;

type Segment = string | number;
type PathResult = { ok: true; segments: Segment[] } | { ok: false; error: MappingError };
type FieldLookup = { found: true; value: WorkflowJsonValue } | { found: false };
export type FieldResolution = ({ ok: true } & FieldLookup) | { ok: false; error: MappingError };

const jsonInputError = {
  invalid: 'INVALID_INPUT', depth: 'INPUT_TOO_DEEP', size: 'INPUT_TOO_LARGE',
} as const satisfies Record<JsonProblem, MappingError['code']>;

export function parseFieldPath(path: string, target = false): PathResult {
  if (path === '$' && !target) return { ok: true, segments: [] };
  if (typeof path !== 'string' || path.length > maxPathLength || !fieldPath.test(path)) {
    return { ok: false, error: mappingError('INVALID_PATH') };
  }
  const segments: Segment[] = [];
  for (const match of path.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|\[([0-9]+)\]/g)) {
    const [, key, arrayIndex] = match;
    if (key !== undefined) {
      if (unsafeKeys.has(key)) return { ok: false, error: mappingError('UNSAFE_PATH') };
      segments.push(key);
    } else {
      const position = Number(arrayIndex);
      if (target || position > maxArrayIndex) return { ok: false, error: mappingError('INVALID_PATH') };
      segments.push(position);
    }
    if (segments.length > maxMappingJsonDepth) return { ok: false, error: mappingError('PATH_TOO_DEEP') };
  }
  return { ok: true, segments };
}

/** Read an already validated JSON value and path without accessing prototypes. */
export function resolveParsedField(input: WorkflowJsonValue, segments: readonly Segment[]): FieldLookup {
  let current = input;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) !== (typeof segment === 'number')) {
      return { found: false };
    }
    const descriptor = Object.getOwnPropertyDescriptor(current, segment);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return { found: false };
    current = descriptor.value as WorkflowJsonValue;
  }
  return { found: true, value: current };
}

export function mappingInputError(problem: JsonProblem): MappingError {
  return mappingError(jsonInputError[problem]);
}

export function resolveField(input: unknown, source: string): FieldResolution {
  const path = parseFieldPath(source);
  if (!path.ok) return path;
  const problem = validateMappingJson(input);
  if (problem) return { ok: false, error: mappingInputError(problem) };
  return { ok: true, ...resolveParsedField(input as WorkflowJsonValue, path.segments) };
}
