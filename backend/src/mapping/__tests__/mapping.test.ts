import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkflowJsonValue } from '../../db/workflow.types';
import type { WebhookEventInput } from '../../webhooks/webhook-event';
import { resolveField, type FieldResolution } from '../field-path';
import { mapFields } from '../map-fields';
import { mappingErrorSchema, type MappingError } from '../mapping-error';
import { maxMappingJsonBytes } from '../mapping-json';
import {
  fieldReferenceSchema, fieldResolutionSchema, mappingConfigSchema, mappingResultSchema, mappingRuleSchema,
  maxMappingConfigurationBytes, maxMappingRules, targetFieldReferenceSchema, type MappingConfig, type MappingResult,
} from '../mapping.schema';

function expectError(result: MappingResult | FieldResolution, code: MappingError['code']): MappingError {
  assert.ok(!result.ok);
  assert.equal(result.error.code, code);
  assert.equal(mappingErrorSchema.safeParse(result.error).success, true);
  return result.error;
}

const simpleConfig = { mappings: [{ source: 'text', target: 'title' }] } satisfies MappingConfig;

function nestedJson(depth: number): WorkflowJsonValue {
  return Array.from({ length: depth }).reduce<WorkflowJsonValue>(value => ({ child: value }), 'leaf');
}

test('reads simple fields and preserves falsy JSON values', () => {
  for (const value of ['', 0, false, null, 'hello']) {
    const result = resolveField({ text: value }, 'text');
    assert.deepEqual(result, { ok: true, found: true, value });
    assert.equal(fieldResolutionSchema.safeParse(result).success, true);
  }
});

test('reads nested objects and hyphenated property names', () => {
  const input = { http: { body: { title: 'Task' }, headers: { 'content-type': 'application/json' } } };
  assert.deepEqual(resolveField(input, 'http.body.title'), { ok: true, found: true, value: 'Task' });
  assert.deepEqual(resolveField(input, 'http.headers.content-type'), { ok: true, found: true, value: 'application/json' });
  assert.deepEqual(resolveField(input, 'http.body'), { ok: true, found: true, value: { title: 'Task' } });
});

test('reads nested and root arrays by explicit index', () => {
  const data = [{ amount: 12 }, { amount: 34 }];
  assert.deepEqual(resolveField({ data: { orders: data } }, 'data.orders[0].amount'), { ok: true, found: true, value: 12 });
  assert.deepEqual(resolveField(data, '[1].amount'), { ok: true, found: true, value: 34 });
  assert.deepEqual(resolveField([[false]], '[0][0]'), { ok: true, found: true, value: false });
  assert.deepEqual(resolveField({ data }, 'data'), { ok: true, found: true, value: data });
});

test('distinguishes missing fields from explicit null without coercing containers', () => {
  const input = { data: { nullValue: null, values: [0], '0': 'object field' } };
  for (const path of ['absent', 'data.absent', 'data.nullValue.child', 'data.values[1]', 'data.values.length', 'data[0]']) {
    assert.deepEqual(resolveField(input, path), { ok: true, found: false });
  }
  assert.deepEqual(resolveField(input, 'data.nullValue'), { ok: true, found: true, value: null });
  assert.deepEqual(resolveField('text', 'length'), { ok: true, found: false });
  assert.deepEqual(resolveField({}, 'toString'), { ok: true, found: false });
  assert.deepEqual(resolveField({ toString: 'owned' }, 'toString'), { ok: true, found: true, value: 'owned' });
});

test('supports the root reference and can project arrays, objects and primitive roots', () => {
  for (const input of [null, false, 4, 'hi', [1, null], { text: true }]) {
    assert.deepEqual(resolveField(input, '$'), { ok: true, found: true, value: input });
    assert.deepEqual(mapFields(input, { output: 'replace', mappings: [{ source: '$', target: 'value' }] }),
      { ok: true, output: { value: input } });
  }
  assert.deepEqual(mapFields([{ text: 'first' }], {
    output: 'replace', mappings: [{ source: '[0].text', target: 'first' }],
  }), { ok: true, output: { first: 'first' } });
  expectError(mapFields([1, 2], { mappings: [{ source: '[0]', target: 'first' }] }), 'MERGE_REQUIRES_OBJECT');
});

test('adds multiple nested fields and preserves the source by default', () => {
  const input = { text: 'source', nested: { existing: true }, number: 3, explicitNull: null };
  const result = mapFields(input, {
    mappings: [
      { source: 'text', target: 'nested.title' },
      { source: 'number', target: 'new.details.amount' },
      { source: 'explicitNull', target: 'nested.empty' },
    ],
  });
  assert.deepEqual(result, {
    ok: true,
    output: { ...input, nested: { existing: true, title: 'source', empty: null }, new: { details: { amount: 3 } } },
  });
  assert.equal(mappingResultSchema.safeParse(result).success, true);
});

test('reads every rule from the original value and permits explicit leaf replacement', () => {
  const result = mapFields({ text: 'original', source: 'new title' }, {
    mappings: [{ source: 'source', target: 'text' }, { source: 'text', target: 'previousText' }],
  });
  assert.deepEqual(result, { ok: true, output: { text: 'new title', source: 'new title', previousText: 'original' } });
});

test('never changes frozen input or mutates sibling paths that shared an input object', () => {
  const shared = Object.freeze({ amount: 3, values: Object.freeze([1, 2]) });
  const input = Object.freeze({ first: shared, second: shared, next: 9 });
  const result = mapFields(input, {
    mappings: [{ source: 'next', target: 'first.amount' }, { source: 'second.values', target: 'copied' }],
  });
  assert.ok(result.ok);
  assert.deepEqual(result.output, { first: { amount: 9, values: [1, 2] }, second: shared, next: 9, copied: [1, 2] });
  assert.equal(input.first.amount, 3);
  assert.ok(Array.isArray(result.output.copied));
  result.output.copied.push(4);
  assert.deepEqual(input.second.values, [1, 2]);
});

test('returns a missing-source error by default and can skip missing rules', () => {
  const input = { text: 'present', explicitNull: null };
  const config = {
    output: 'replace',
    mappings: [{ source: 'absent', target: 'missing.child' }, { source: 'explicitNull', target: 'kept' }],
  } satisfies MappingConfig;
  const error = expectError(mapFields(input, config), 'MISSING_SOURCE');
  assert.equal(error.ruleIndex, 0);
  assert.equal(error.field, 'source');
  assert.deepEqual(mapFields(input, { ...config, onMissing: 'skip' }), { ok: true, output: { kept: null } });
});

test('rejects duplicate and ancestor targets regardless of rule order or missing sources', () => {
  const rule = { source: 'text', target: 'title' };
  const duplicate = { mappings: [rule, { ...rule, source: 'absent' }], onMissing: 'skip' };
  assert.equal(mappingConfigSchema.safeParse(duplicate).success, false);
  const error = expectError(mapFields({ text: 'present' }, duplicate), 'DUPLICATE_TARGET');
  assert.equal(error.ruleIndex, 1);
  assert.equal(error.field, 'target');
  const child = { source: 'text', target: 'title.child' };
  const sibling = { source: 'text', target: 'title-other' };
  for (const mappings of [[rule, sibling, child], [child, sibling, rule]]) {
    expectError(mapFields({ text: 'present' }, { mappings }), 'TARGET_CONFLICT');
  }
});

test('rejects nested writes through null, arrays or primitives already present in merge output', () => {
  for (const value of [null, 0, false, '', []]) {
    expectError(mapFields({ text: 'present', section: value }, {
      mappings: [{ source: 'text', target: 'section.title' }],
    }), 'TARGET_CONFLICT');
  }
});

test('rejects malformed paths and limits array subscripts', () => {
  for (const path of ['', ' x', 'x\n', 'a..b', 'a[0]b', 'a.[0]', 'a.0', 'a[-1]', 'a[01]', 'a[1.5]',
    'a[4294967295]', 'a[*]', 'a["b"]', '$.a', 'a+b', 'fn()', 'x'.repeat(257)]) {
    expectError(resolveField({}, path), 'INVALID_PATH');
    assert.equal(fieldReferenceSchema.safeParse(path).success, false);
  }
  assert.deepEqual(resolveField([], '[4294967294]'), { ok: true, found: false });
  for (const target of ['[0]', 'items[0].title', '$']) {
    expectError(mapFields({ text: 'value' }, { mappings: [{ source: 'text', target }] }), 'INVALID_PATH');
    assert.equal(targetFieldReferenceSchema.safeParse(target).success, false);
  }
});

test('rejects prototype-pollution fields in source paths, target paths and JSON values', () => {
  const marker = 'mappingPollutionSentinel';
  for (const unsafe of ['__proto__', 'constructor', 'prototype']) {
    expectError(resolveField({}, `root.${unsafe}.${marker}`), 'UNSAFE_PATH');
    const error = expectError(mapFields({ text: true }, {
      mappings: [{ source: 'text', target: `${unsafe}.${marker}` }],
    }), 'UNSAFE_PATH');
    assert.equal(error.field, 'target');
    const input: unknown = JSON.parse(`{"text":"value","nested":{"${unsafe}":true}}`);
    expectError(mapFields(input, simpleConfig), 'INVALID_INPUT');
  }
  assert.equal(Object.hasOwn(Object.prototype, marker), false);
});

test('rejects non-JSON objects, sparse arrays, accessors and proxies without invoking user code', () => {
  const accessor = Object.defineProperty({}, 'text', { enumerable: true, get() { assert.fail('getter was invoked'); } });
  const proxy = new Proxy({}, { ownKeys() { assert.fail('proxy was invoked'); } });
  const cyclic: { text?: unknown } = {};
  cyclic.text = cyclic;
  for (const input of [accessor, proxy, new Date(), { text: Infinity }, { text: undefined }, { text: [, 'hole'] },
    Object.create({ text: 'inherited' }), { text: 2n }, cyclic]) {
    expectError(mapFields(input, simpleConfig), 'INVALID_INPUT');
    expectError(resolveField(input, 'text'), 'INVALID_INPUT');
  }
  const config = Object.defineProperty({}, 'mappings', { enumerable: true, get() { assert.fail('config getter was invoked'); } });
  expectError(mapFields({}, config), 'INVALID_CONFIGURATION');
});

test('enforces path and document depth limits at both input and output', () => {
  const path = Array(24).fill('child').join('.');
  assert.deepEqual(resolveField(nestedJson(24), path), { ok: true, found: true, value: 'leaf' });
  expectError(resolveField({}, path + '.child'), 'PATH_TOO_DEEP');
  expectError(mapFields({ text: true }, { mappings: [{ source: 'text', target: path + '.child' }] }), 'PATH_TOO_DEEP');
  expectError(resolveField(nestedJson(25), '$'), 'INPUT_TOO_DEEP');
  expectError(mapFields(nestedJson(24), {
    output: 'replace', mappings: [{ source: '$', target: 'wrapped' }],
  }), 'OUTPUT_TOO_DEEP');
});

test('enforces limits on configuration bytes and mapping count and validates strict shapes', () => {
  const rules = Array.from({ length: maxMappingRules }, (_, index) => ({ source: 'text', target: 'field' + index }));
  assert.equal(mappingConfigSchema.safeParse({ mappings: rules }).success, true);
  expectError(mapFields({ text: true }, { mappings: [...rules, { source: 'text', target: 'extra' }] }), 'TOO_MANY_MAPPINGS');
  expectError(mapFields({}, { mappings: [], unknown: 'x'.repeat(maxMappingConfigurationBytes) }), 'CONFIGURATION_TOO_LARGE');
  for (const config of [{ mappings: [] }, { ...simpleConfig, output: 'mutate' }, { ...simpleConfig, operation: 'eval' },
    { ...simpleConfig, onMissing: 'null' }, { mappings: [{ ...rules[0], operator: 'uppercase' }] }]) {
    expectError(mapFields({ text: true }, config), 'INVALID_CONFIGURATION');
    assert.equal(mappingConfigSchema.safeParse(config).success, false);
  }
  assert.equal(mappingRuleSchema.safeParse({ source: 3, target: 'x' }).success, false);
  assert.equal(mappingResultSchema.safeParse({ ok: true, output: [], unexpected: 'x' }).success, false);
});

test('uses UTF-8 byte limits for input and copied output', () => {
  const exact = 'é'.repeat((maxMappingJsonBytes - 2) / 2);
  assert.equal(resolveField(exact, '$').ok, true);
  expectError(resolveField(exact + 'é', '$'), 'INPUT_TOO_LARGE');
  const input = { text: 'x'.repeat(70 * 1024) };
  expectError(mapFields(input, {
    output: 'replace',
    mappings: [{ source: 'text', target: 'one' }, { source: 'text', target: 'two' }],
  }), 'OUTPUT_TOO_LARGE');
});

test('accepts the HTTP Request output shape with objects, arrays, and booleans', () => {
  const input = {
    upstream: 'kept', http: { status: 200, ok: true, headers: { 'content-type': 'application/json' },
      body: { title: 'Example', completed: false, items: [{ id: 12 }] } },
  };
  assert.deepEqual(mapFields(input, {
    output: 'replace',
    mappings: [
      { source: 'http.body.title', target: 'taskTitle' },
      { source: 'http.body.completed', target: 'isCompleted' },
      { source: 'http.body.items[0].id', target: 'task.id' },
    ],
  }), { ok: true, output: { taskTitle: 'Example', isCompleted: false, task: { id: 12 } } });
});

test('accepts verified webhook event metadata and business data shapes', () => {
  const input: WebhookEventInput = {
    event: { type: 'order.created', deliveryId: 'delivery-1', receivedAt: '2026-12-01T00:00:00.000Z' },
    data: { customer: { name: 'rahul' }, orders: [{ amount: 42 }] },
  };
  assert.deepEqual(mapFields(input, {
    output: 'replace',
    mappings: [
      { source: 'data.customer.name', target: 'customerName' },
      { source: 'data.orders[0].amount', target: 'order.amount' },
      { source: 'event.type', target: 'eventType' },
    ],
  }), { ok: true, output: { customerName: 'rahul', order: { amount: 42 }, eventType: 'order.created' } });
});
