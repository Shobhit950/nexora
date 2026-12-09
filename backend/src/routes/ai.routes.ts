import express, { Router, type ErrorRequestHandler } from 'express';
import { requireAuth } from '../middleware/require-auth';
import { generateWorkflow, WorkflowGenerationError } from '../services/workflow-generation.service';
import { generateWorkflowSchema, maxWorkflowPromptLength } from '../validators/ai-workflow.schema';

const windowMs = 60_000;
const maxUserRequests = 5;
const maxProcessRequests = 20;
let currentWindow = -1;
let requestCount = 0;
const userRequests = new Map<string, number>();

export const aiRouter = Router();
aiRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
aiRouter.post('/workflows/generate', requireAuth, express.json({ limit: '16kb', inflate: false }), async (req, res) => {
  const parsed = generateWorkflowSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: 'INVALID_PROMPT', error: `Supply a nonempty prompt of at most ${maxWorkflowPromptLength} characters.` });
    return;
  }

  const now = Date.now();
  const window = Math.floor(now / windowMs);
  if (window !== currentWindow) {
    currentWindow = window;
    requestCount = 0;
    userRequests.clear();
  }
  const userId = res.locals.userId;
  const userCount = userRequests.get(userId) ?? 0;
  if (userCount >= maxUserRequests || requestCount >= maxProcessRequests) {
    res.set('Retry-After', String(Math.ceil((windowMs - (now % windowMs)) / 1_000)));
    res.status(429).json({ code: 'AI_RATE_LIMIT', error: 'Workflow generation rate limit exceeded.' });
    return;
  }
  userRequests.set(userId, userCount + 1);
  requestCount++;

  const client = new AbortController();
  const abort = () => client.abort();
  res.on('close', abort);
  try {
    const draft = await generateWorkflow(parsed.data.prompt, client.signal);
    if (!res.destroyed) res.json(draft);
  } finally {
    res.off('close', abort);
  }
});

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.destroyed) return;
  if (res.headersSent) { next(new Error('Workflow generation failed.')); return; }
  if (error instanceof WorkflowGenerationError) {
    res.status(error.status).json({ code: error.code, error: error.message });
  } else if (typeof error === 'object' && error && 'status' in error &&
      (error.status === 400 || error.status === 413 || error.status === 415)) {
    res.status(error.status).json({ code: 'INVALID_PROMPT', error: 'Invalid workflow generation request body.' });
  } else {
    res.status(503).json({ code: 'AI_UNAVAILABLE', error: 'Workflow generation is unavailable.' });
  }
};
aiRouter.use(handleError);
