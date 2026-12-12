import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';

export async function createViteTestServer() {
  // Each test process needs its own cache while Vite's dev server is running.
  const cacheDir = await mkdtemp(join(tmpdir(), 'nexora-vite-test-'));
  let server;
  after(async () => {
    try {
      await server?.close();
    } finally {
      await rm(cacheDir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  server = await createServer({
    configFile: false,
    cacheDir,
    plugins: [react()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  return server;
}
