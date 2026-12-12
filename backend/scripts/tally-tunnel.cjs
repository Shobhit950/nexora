const { createServer, request } = require('node:http');

const registrationId = process.env.NEXORA_TALLY_REGISTRATION_ID ?? '';
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(registrationId)) {
  throw new Error('Set NEXORA_TALLY_REGISTRATION_ID to the webhook registration UUID.');
}
const path = '/api/webhooks/' + registrationId;
const allowedHeaders = ['content-type', 'content-length', 'content-encoding', 'tally-signature'];

const proxy = createServer({ headersTimeout: 5_000, requestTimeout: 9_500 }, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' || req.url !== path) {
    res.writeHead(404).end();
    return;
  }
  const headers = {};
  for (const name of allowedHeaders) {
    const values = req.headersDistinct[name];
    if (values?.length > 1) {
      res.writeHead(name === 'tally-signature' ? 401 : 400).end();
      return;
    }
    if (values?.[0] !== undefined) headers[name] = values[0];
  }
  const upstream = request({ hostname: '127.0.0.1', port: 8000, method: 'POST', path, headers }, reply => {
    if (res.destroyed || res.writableEnded) {
      reply.resume();
      return;
    }
    for (const name of ['content-type', 'retry-after']) {
      if (reply.headers[name] !== undefined) res.setHeader(name, reply.headers[name]);
    }
    res.writeHead(reply.statusCode);
    reply.on('error', () => res.destroy());
    reply.pipe(res);
  });
  const timer = setTimeout(() => {
    if (res.headersSent) res.destroy();
    else res.writeHead(504).end();
    upstream.destroy();
  }, 9_500);
  res.once('close', () => {
    clearTimeout(timer);
    upstream.destroy();
  });
  upstream.on('error', () => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(502).end();
  });
  req.on('error', () => upstream.destroy());
  req.pipe(upstream);
});
proxy.listen(8011, '127.0.0.1', () => console.log('Restricted Tally receiver listening on loopback port 8011.'));
