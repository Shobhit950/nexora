import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

export const salesRecipient = 'sales@example.test';

export function salesNotificationGraph(trigger: 'manualTrigger' | 'webhookTrigger') {
  const position = { x: 0, y: 0 };
  const prefix = trigger === 'webhookTrigger' ? 'data.' : '';
  const field = { name: prefix + 'name', email: prefix + 'email', budget: prefix + 'budget' };
  const sales = { id: 'sales', type: 'sendEmail', position, data: {
    recipientMode: 'static', recipientEmail: salesRecipient, subject: 'Large lead for {{' + field.name + '}}',
    text: 'Budget {{' + field.budget + '}}',
  } };
  return {
    nodes: [
      { id: 'start', type: trigger, position, data: {} },
      { id: 'lead', type: 'saveLead', position, data: { namePath: field.name, emailPath: field.email, budgetPath: field.budget } },
      { id: 'welcome', type: 'sendEmail', position, data: {
        recipientPath: field.email, subject: 'Welcome {{' + field.name + '}}', text: 'Lead {{saveLead.id}}',
      } },
      { id: 'budget', type: 'condition', position, data: { field: field.budget, operator: 'greaterThan', value: 50_000 } },
      sales,
    ],
    edges: [
      { id: 'save', source: 'start', target: 'lead' },
      { id: 'welcome', source: 'lead', target: 'welcome' },
      { id: 'check', source: 'welcome', target: 'budget' },
      { id: 'notify', source: 'budget', target: 'sales', sourceHandle: 'true' },
    ],
  };
}

export function mockResend(t: TestContext, mode: 'test' | 'live' = 'test') {
  t.mock.property(process, 'env', {
    ...process.env,
    EMAIL_SEND_MODE: mode,
    EMAIL_FROM: 'sender@example.test',
    RESEND_API_KEY: 're_fake_test_only',
    RESEND_DEBUG: 'false',
    RESEND_BASE_URL: 'https://unused.example.test',
    EMAIL_TEST_RECIPIENTS: 'delivered@resend.dev',
    EMAIL_WEBHOOK_RECIPIENTS: 'delivered@resend.dev',
  });

  const realFetch = globalThis.fetch;
  const requests: { message: unknown; key: string; signal: AbortSignal }[] = [];
  let respond: (signal: AbortSignal) => Promise<Response> = async () => Response.json({ id: 'mock-provider-id' });
  t.mock.method(globalThis, 'fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const url = new URL(resource instanceof Request ? resource.url : resource);
    if (url.hostname === '127.0.0.1') return realFetch(resource, init);
    assert.equal(url.href, 'https://api.resend.com/emails');
    assert.equal(init?.method, 'POST');
    assert.equal(typeof init?.body, 'string');
    assert.ok(init?.signal);
    const headers = new Headers(init.headers);
    const key = headers.get('Idempotency-Key');
    assert.ok(key);
    requests.push({ key, signal: init.signal, message: JSON.parse(init.body as string) as unknown });
    return respond(init.signal);
  });
  return { requests, replyWith: (reply: typeof respond) => { respond = reply; } };
}
