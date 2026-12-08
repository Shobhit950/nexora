import { evaluateCondition } from '../evaluate-condition';
import type { ConditionDefinition } from '../condition.schema';

const rule = {
  operator: 'AND',
  conditions: [
    { field: 'data.order.amount', operator: 'greaterThan', value: 50_000 },
    { field: 'data.customer.email', operator: 'exists' },
    { field: 'data.order.status', operator: 'equals', value: 'paid' },
  ],
} satisfies ConditionDefinition;

const examples = [
  { name: 'Paid order above ₹50,000 with customer email', amount: 75_000, status: 'paid' },
  { name: 'Paid order at ₹50,000 with customer email', amount: 50_000, status: 'paid' },
];

for (const { name, amount, status } of examples) {
  const outcome = evaluateCondition({
    data: { order: { amount, status }, customer: { email: 'customer@example.test' } },
  }, rule);
  console.log('%s %s', name, JSON.stringify(outcome));
  if ('error' in outcome) process.exitCode = 1;
}
