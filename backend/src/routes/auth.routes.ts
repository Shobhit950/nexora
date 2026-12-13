import cookieParser from 'cookie-parser';
import express, { Router, type ErrorRequestHandler } from 'express';
import { authProxySecret, frontendOrigin, isProduction } from '../config/env';
import { loginController, logoutController, meController, refreshController, signupController } from '../controllers/auth.controller';
import { authRateLimit } from '../middleware/auth-rate-limit';
import { requireAuth } from '../middleware/require-auth';

export const authRouter = Router();

authRouter.use((req, res, next) => {
  const origin = req.get('Origin');
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST' && origin !== undefined && origin !== frontendOrigin) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  next();
});
const proxyOptions = { production: isProduction, ...(authProxySecret && { secret: authProxySecret }) };
const authJson = express.json({ limit: '16kb', inflate: false });
authRouter.post('/signup', authRateLimit('signup', proxyOptions), authJson, signupController);
authRouter.post('/login', authRateLimit('login', proxyOptions), authJson, loginController);
authRouter.get('/me', requireAuth, meController);
authRouter.post('/refresh', authJson, cookieParser(), refreshController);
authRouter.post('/logout', authJson, cookieParser(), logoutController);

const handleAuthError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) { next(error); return; }
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 400 || status === 413 || status === 415) {
    res.status(status).json({ error: 'Invalid authentication request' });
    return;
  }
  res.status(500).json({ error: 'Authentication request failed' });
};
authRouter.use(handleAuthError);
