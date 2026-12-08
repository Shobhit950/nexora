import { types } from 'node:util';
import type { WorkflowJsonValue } from '../db/workflow.types';
import { isSafeWorkflowJson } from '../validators/workflow-json';

export const maxMappingJsonBytes = 128 * 1024;
export const maxMappingJsonDepth = 24;
export type MappingJsonObject = Record<string, WorkflowJsonValue>;
export type JsonProblem = 'invalid' | 'depth' | 'size';

export function isJsonObject(value: WorkflowJsonValue): value is MappingJsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Inspect descriptors before reusing the shared JSON validator. This keeps
 * accessors, proxies, array holes, and unbounded serialization out of mapping.
 */
export function validateMappingJson(value: unknown, byteLimit = maxMappingJsonBytes): JsonProblem | undefined {
  let remaining = byteLimit;
  const ancestors = new Set<object>();

  function chargeText(text: string): boolean {
    if (text.length + 2 > remaining) return false;
    remaining -= Buffer.byteLength(JSON.stringify(text));
    return remaining >= 0;
  }

  function visit(current: unknown, depth: number): JsonProblem | undefined {
    if (depth > maxMappingJsonDepth) return 'depth';
    if (typeof current === 'string') return chargeText(current) ? undefined : 'size';
    if (current === null || typeof current === 'boolean' || (typeof current === 'number' && Number.isFinite(current))) {
      remaining -= JSON.stringify(current).length;
      return remaining < 0 ? 'size' : undefined;
    }
    if (typeof current !== 'object' || types.isProxy(current) || ancestors.has(current)) return 'invalid';

    const array = Array.isArray(current);
    if (Object.getPrototypeOf(current) !== (array ? Array.prototype : Object.prototype)) return 'invalid';
    const keys = Reflect.ownKeys(current);
    if (array && keys.length !== current.length + 1) return 'invalid';
    const length = array ? current.length : keys.length;
    remaining -= 2 + Math.max(0, length - 1);
    if (remaining < 0) return 'size';

    ancestors.add(current);
    for (let index = 0; index < length; index++) {
      const key = keys[index];
      if (typeof key !== 'string' || (array && key !== String(index))) return 'invalid';
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return 'invalid';
      if (!array) {
        remaining--;
        if (!chargeText(key)) return 'size';
      }
      const problem = visit(descriptor.value, depth + 1);
      if (problem) return problem;
    }
    ancestors.delete(current);
  }

  return visit(value, 0) ?? (isSafeWorkflowJson(value) ? undefined : 'invalid');
}
