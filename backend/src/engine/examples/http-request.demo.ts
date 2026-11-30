import { executeWorkflow } from '../execution-engine';

async function main() {
  const position = { x: 0, y: 0 };
  const result = await executeWorkflow({
    nodes: [
      { id: 'start', type: 'manualTrigger', position, data: {} },
      {
        id: 'request',
        type: 'httpRequest',
        position,
        data: { method: 'GET', url: 'https://example.com/', timeoutMs: 3_000 },
      },
    ],
    edges: [{ id: 'start-request', source: 'start', target: 'request' }],
  }, { text: 'Hello Nexora' }, { timeoutMs: 5_000, enableHttpRequest: true });

  if (result.status !== 'success') {
    console.error(result.error.message);
    process.exitCode = 1;
    return;
  }

  // Print execution metadata without displaying the remote response body or headers.
  const output = result.output;
  const response = output && typeof output === 'object' && !Array.isArray(output) ? output.http : null;
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    process.exitCode = 1;
    return;
  }
  console.log('Node order: %s', result.nodes.map(node => node.nodeType).join(' -> '));
  console.log('HTTP status: %s (ok: %s)', response.status, response.ok);
}

void main().catch(() => {
  console.error('The HTTP Request demo could not complete.');
  process.exitCode = 1;
});
