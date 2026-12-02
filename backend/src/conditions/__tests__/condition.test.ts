import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapFields } from '../../mapping/map-fields';
import type { ConditionErrorCode } from '../condition-error';
import { conditionConfigSchema, maxConditionConfigBytes, maxConditions, maxGroupDepth, type ConditionDefinition } from '../condition.schema';
import { evaluateCondition, type ConditionResult } from '../evaluate-condition';

const exists = { field: 'data.value', operator: 'exists' } satisfies ConditionDefinition;

function expectError(result: ConditionResult, code: ConditionErrorCode, path: number[] = []): void {
  assert.ok('error' in result);
  assert.equal(result.error.code, code);
  assert.deepEqual(result.error.conditionPath, path);
  assert.ok(result.error.message.length > 0);
}

test('checks numeric ordering and inclusive boundaries for all four operators', () => {
  const cases = [
    ['greaterThan', 49_999, false], ['greaterThan', 50_000, false], ['greaterThan', 75_000, true],
    ['greaterThanOrEqual', 49_999, false], ['greaterThanOrEqual', 50_000, true], ['greaterThanOrEqual', 75_000, true],
    ['lessThan', 49_999, true], ['lessThan', 50_000, false], ['lessThan', 75_000, false],
    ['lessThanOrEqual', 49_999, true], ['lessThanOrEqual', 50_000, true], ['lessThanOrEqual', 75_000, false],
  ] as const;
  for (const [operator, amount, result] of cases) {
    const config = { field: 'data.order.amount', operator, value: 50_000 } satisfies ConditionDefinition;
    assert.deepEqual(evaluateCondition({ data: { order: { amount } } }, config), { result });
  }
});

test('compares strings, numbers, booleans, and null with strict scalar equality', () => {
  const cases = [
    ['paid', 'paid', true], ['paid', 'Paid', false], ['paid ', 'paid', false], ['', '', true],
    [10.5, 10.5, true], [0, -0, true], [10, 20, false],
    [false, false, true], [true, false, false], [null, null, true],
  ] as const;
  for (const [actual, value, equal] of cases) {
    const input = { data: { value: actual } };
    assert.deepEqual(evaluateCondition(input, { field: 'data.value', operator: 'equals', value }), { result: equal });
    assert.deepEqual(evaluateCondition(input, { field: 'data.value', operator: 'notEquals', value }), { result: !equal });
  }
});

test('distinguishes absence from explicit null and accepts any present JSON kind for existence', () => {
  for (const value of [null, false, 0, '', [], {}]) {
    const input = { data: { value } };
    assert.deepEqual(evaluateCondition(input, exists), { result: true });
    assert.deepEqual(evaluateCondition(input, { ...exists, operator: 'notExists' }), { result: false });
  }
  for (const input of [{}, { data: {} }, { data: null }]) {
    assert.deepEqual(evaluateCondition(input, exists), { result: false });
    assert.deepEqual(evaluateCondition(input, { ...exists, operator: 'notExists' }), { result: true });
    for (const operator of ['equals', 'notEquals', 'greaterThan'] as const) {
      expectError(evaluateCondition(input, { ...exists, operator, value: 0 }), 'MISSING_FIELD');
    }
  }
});

test('reuses indexed array, nested object, and root resolution', () => {
  const input = { data: { orders: [{ status: 'new' }, { status: 'paid' }] } };
  assert.deepEqual(evaluateCondition(input, { field: 'data.orders[1].status', operator: 'equals', value: 'paid' }), { result: true });
  assert.deepEqual(evaluateCondition(input, { field: 'data.orders[2]', operator: 'notExists' }), { result: true });
  assert.deepEqual(evaluateCondition([[34]], { field: '[0][0]', operator: 'lessThan', value: 35 }), { result: true });
  assert.deepEqual(evaluateCondition(null, { field: '$', operator: 'equals', value: null }), { result: true });
});

test('rejects mixed types and ambiguous ordering without coercing either operand', () => {
  for (const [actual, value] of [['50001', 50001], [false, 0], [null, ''], [null, 0], [0, null], [[], false], [{}, null]] as const) {
    for (const operator of ['equals', 'notEquals'] as const) {
      expectError(evaluateCondition({ actual }, { field: 'actual', operator, value }), 'TYPE_MISMATCH');
    }
  }
  for (const actual of ['50001', null, false, [], {}]) {
    expectError(evaluateCondition({ actual }, { field: 'actual', operator: 'greaterThan', value: 50000 }), 'TYPE_MISMATCH');
  }
  for (const value of ['50000', false, null, [], {}, Infinity, NaN]) {
    expectError(evaluateCondition({ actual: 75000 }, { field: 'actual', operator: 'greaterThan', value }), 'INVALID_CONFIGURATION');
  }
  expectError(evaluateCondition({ actual: {} }, { field: 'actual', operator: 'equals', value: {} }), 'INVALID_CONFIGURATION');
});

test('evaluates nested AND and OR groups with mixed outcomes', () => {
  const rule = {
    operator: 'AND',
    conditions: [
      { field: 'amount', operator: 'greaterThan', value: 50000 },
      { operator: 'OR', conditions: [
        { field: 'email', operator: 'exists' },
        { field: 'phone', operator: 'exists' },
      ] },
      { field: 'status', operator: 'equals', value: 'paid' },
    ],
  } satisfies ConditionDefinition;
  for (const [input, result] of [
    [{ amount: 75000, email: 'example@example.test', status: 'paid' }, true],
    [{ amount: 75000, phone: '5550001', status: 'paid' }, true],
    [{ amount: 75000, status: 'paid' }, false],
    [{ amount: 50000, email: 'example@example.test', status: 'paid' }, false],
    [{ amount: 75000, email: 'example@example.test', status: 'pending' }, false],
  ] as const) {
    assert.deepEqual(evaluateCondition(input, rule), { result });
  }
});

test('returns the first comparison error even if an earlier result settles the group', () => {
  for (const operator of ['AND', 'OR'] as const) {
    const rule = {
      operator,
      conditions: [
        { field: 'first', operator: 'equals', value: true },
        { operator: 'OR', conditions: [
          { field: 'amount', operator: 'greaterThan', value: 1 },
          { field: 'missing', operator: 'equals', value: 2 },
        ] },
      ],
    } satisfies ConditionDefinition;
    const input = { first: operator === 'OR', amount: '3' };
    expectError(evaluateCondition(input, rule), 'TYPE_MISMATCH', [1, 0]);
  }
});

test('rejects unknown operators and sanitizes errors from configuration and payloads', () => {
  const marker = 'private-unrecognized-expression';
  const invalid = {
    operator: 'AND', conditions: [exists, { field: 'amount', operator: marker, value: marker }],
  };
  const result = evaluateCondition({ amount: marker }, invalid);
  expectError(result, 'UNSUPPORTED_OPERATOR', [1]);
  assert.doesNotMatch(JSON.stringify(result), /private-unrecognized-expression/);
  expectError(evaluateCondition({}, { operator: 'all', conditions: [exists] }), 'UNSUPPORTED_OPERATOR');
  expectError(evaluateCondition({}, { field: 'x', operator: 'exists', unknown: marker }), 'INVALID_CONFIGURATION');
});

test('requires strict configuration and rejects ambiguous operands and empty groups', () => {
  const malformed = [
    { ...exists, value: null },
    { field: 'amount', operator: 'equals' },
    { operator: 'AND', conditions: [] },
    { operator: 'OR', conditions: [exists], field: 'ambiguous' },
    { ...exists, conditions: [exists] },
    [exists],
  ];
  for (const config of malformed) {
    expectError(evaluateCondition({}, config), 'INVALID_CONFIGURATION');
    assert.equal(conditionConfigSchema.safeParse(config).success, false);
  }
});

test('rejects unsafe, malformed, and excessive field paths with the shared path validator', () => {
  for (const field of ['root.__proto__.sentinel', 'constructor.x', 'root.prototype.x']) {
    expectError(evaluateCondition({}, { ...exists, field }), 'UNSAFE_PATH');
  }
  for (const field of ['data[*]', 'data..name', 'function()', '$.a', 'x > 2']) {
    expectError(evaluateCondition({}, { ...exists, field }), 'INVALID_PATH');
  }
  expectError(evaluateCondition({}, { ...exists, field: Array(25).fill('x').join('.') }), 'PATH_TOO_DEEP');
  assert.equal(Object.hasOwn(Object.prototype, 'sentinel'), false);
});

test('limits both group depth and the number of comparisons across groups', () => {
  const nest = (depth: number) => Array.from({ length: depth }).reduce<ConditionDefinition>(
    child => ({ operator: 'AND', conditions: [child] }), exists,
  );
  const input = { data: { value: 1 } };
  assert.deepEqual(evaluateCondition(input, nest(maxGroupDepth)), { result: true });
  expectError(evaluateCondition(input, nest(maxGroupDepth + 1)), 'GROUP_TOO_DEEP', [0, 0, 0, 0, 0]);
  const comparisons = Array.from({ length: maxConditions }, () => exists);
  assert.deepEqual(evaluateCondition(input, { operator: 'AND', conditions: comparisons }), { result: true });
  expectError(evaluateCondition(input, { operator: 'AND', conditions: [...comparisons, exists] }), 'TOO_MANY_CONDITIONS');
  expectError(evaluateCondition(input, { operator: 'AND', conditions: [
    { operator: 'OR', conditions: comparisons.slice(0, 30) },
    { operator: 'OR', conditions: [...comparisons.slice(30), exists] },
  ] }), 'TOO_MANY_CONDITIONS', [1, 20]);
});

test('enforces configuration and input byte budgets and refuses overly deep input', () => {
  const tooLarge = 'é'.repeat(maxConditionConfigBytes / 2);
  expectError(evaluateCondition({}, { field: 'data', operator: 'equals', value: tooLarge }), 'CONFIGURATION_TOO_LARGE');
  expectError(evaluateCondition({ data: { value: 'x'.repeat(128 * 1024) } }, exists), 'INPUT_TOO_LARGE');
  const deep = Array.from({ length: 25 }).reduce<unknown>(value => ({ child: value }), true);
  expectError(evaluateCondition(deep, exists), 'INPUT_TOO_DEEP');
});

test('rejects accessors, proxies, unsafe keys, and cycles before reading untrusted properties', () => {
  const accessor = Object.defineProperty({}, 'field', { enumerable: true, get() { assert.fail('getter ran'); } });
  const proxy = new Proxy({}, { ownKeys() { assert.fail('proxy trap ran'); } });
  const cyclic: { conditions?: unknown[] } = {};
  cyclic.conditions = [cyclic];
  const unsafe = JSON.parse('{"data":{"__proto__":{"sentinel":true}}}');
  for (const value of [accessor, proxy, cyclic, unsafe]) {
    expectError(evaluateCondition({}, value), 'INVALID_CONFIGURATION');
    expectError(evaluateCondition(value, exists), 'INVALID_INPUT');
  }
});

test('preserves frozen workflow data and condition definitions', () => {
  const input = Object.freeze({ data: Object.freeze({ value: Object.freeze([75000]) }) });
  const leaf = Object.freeze({ field: 'data.value[0]', operator: 'greaterThan', value: 50000 } as const);
  const config = Object.freeze({ operator: 'AND', conditions: Object.freeze([leaf]) });
  assert.deepEqual(evaluateCondition(input, config), { result: true });
  assert.deepEqual(input, { data: { value: [75000] } });
  assert.deepEqual(config, { operator: 'AND', conditions: [{ field: 'data.value[0]', operator: 'greaterThan', value: 50000 }] });
});

test('evaluates conditions against output from the existing mapping library', () => {
  const input = { http: { body: { status: 'paid', amount: 75000 } } };
  const mapped = mapFields(input, { output: 'replace', mappings: [
    { source: 'http.body.status', target: 'order.status' },
    { source: 'http.body.amount', target: 'order.amount' },
  ] });
  assert.ok(mapped.ok);
  assert.deepEqual(evaluateCondition(mapped.output, {
    operator: 'AND',
    conditions: [
      { field: 'order.status', operator: 'equals', value: 'paid' },
      { field: 'order.amount', operator: 'greaterThan', value: 50000 },
    ],
  }), { result: true });
});
