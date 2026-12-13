const backendOrigin = URL.parse(process.env.BACKEND_ORIGIN || '');
if (!backendOrigin || backendOrigin.protocol !== 'https:' || backendOrigin.href !== backendOrigin.origin + '/') {
  throw new Error('Set BACKEND_ORIGIN to the exact HTTPS backend origin for the Vercel API proxy.');
}
if (process.env.VITE_API_BASE_URL && process.env.VITE_API_BASE_URL !== '/') {
  throw new Error('Leave VITE_API_BASE_URL unset or set to / when using the Vercel API proxy.');
}

const browserApis = ['workflows', 'executions', 'integrations', 'ai', 'webhook-registrations'];

export const config = {
  framework: 'vite',
  outputDirectory: 'dist',
  rewrites: [
    ...['me', 'refresh', 'logout'].map(action => ({
      source: '/api/auth/' + action,
      destination: backendOrigin.origin + '/api/auth/' + action,
    })),
    ...browserApis.map(prefix => ({
      source: `/api/${prefix}/:path*`,
      destination: `${backendOrigin.origin}/api/${prefix}/:path*`,
    })),
    { source: '/((?!api(?:/|$)|assets(?:/|$)).*)', destination: '/index.html' },
  ],
};
