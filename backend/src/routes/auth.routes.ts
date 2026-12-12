import cookieParser from 'cookie-parser';
import express, { Router, type ErrorRequestHandler } from 'express';
import { frontendOrigin } from '../config/env';
import { loginController, logoutController, meController, refreshController, signupController } from '../controllers/auth.controller';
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
authRouter.use(express.json({ limit: '16kb', inflate: false }));

authRouter.post('/signup', signupController);
authRouter.post('/login', loginController);
authRouter.get('/me', requireAuth, meController);
authRouter.post('/refresh', cookieParser(), refreshController);
authRouter.post('/logout', cookieParser(), logoutController);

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
