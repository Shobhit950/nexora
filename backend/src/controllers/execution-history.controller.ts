import type { ErrorRequestHandler, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { AuthLocals } from '../middleware/require-auth';
import { getExecutionAnalytics } from '../services/execution-analytics.service';
import { getExecution, listExecutions } from '../services/execution-history.service';
import { executionAnalyticsSchema, executionParamsSchema, listExecutionsSchema } from '../validators/execution-history.validator';

type AuthResponse = Response<unknown, AuthLocals>;

export async function listExecutionsController(req: Request, res: AuthResponse) {
  res.json(await listExecutions(res.locals.userId, listExecutionsSchema.parse(req.query)));
}

export async function getExecutionAnalyticsController(req: Request, res: AuthResponse) {
  const { period } = executionAnalyticsSchema.parse(req.query);
  res.json(await getExecutionAnalytics(res.locals.userId, period));
}

export async function getExecutionController(req: Request, res: AuthResponse) {
  const { id } = executionParamsSchema.parse(req.params);
  const execution = await getExecution(res.locals.userId, id);
  if (!execution) {
    res.status(404).json({ error: 'Execution not found' });
    return;
  }
  res.json(execution);
}

export const handleExecutionHistoryError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof ZodError) {
    const fields = [...new Set(error.issues.map(issue => issue.path.join('.') || 'request'))];
    res.status(400).json({ error: 'Invalid execution history request', fields });
    return;
  }
  if (error instanceof URIError) {
    res.status(400).json({ error: 'Invalid execution history request' });
    return;
  }

  console.error('Execution history request failed');
  res.status(500).json({ error: 'Unable to retrieve execution history' });
};
