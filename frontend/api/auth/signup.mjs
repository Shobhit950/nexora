import { createAuthProxy } from '../../auth-proxy.mjs';

export default { fetch: createAuthProxy('signup') };
