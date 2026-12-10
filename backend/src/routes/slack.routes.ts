import express, { Router, type ErrorRequestHandler } from 'express';
import { SlackDeliveryError } from '../engine/executors/send-slack.executor';
import { requireAuth } from '../middleware/require-auth';
import { deleteSlackConnection, getSlackStatus, saveSlackConnection, testSlackConnection } from '../services/slack.service';
import { slackConnectionSchema } from '../validators/slack.schema';

export const slackRouter = Router();
slackRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
slackRouter.use(requireAuth);
slackRouter.get('/', async (_req, res) => {
  res.json(await getSlackStatus(res.locals.userId));
});
slackRouter.put('/', express.json({ limit: '2kb', inflate: false }), async (req, res) => {
  const parsed = slackConnectionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Enter a valid Slack Incoming Webhook URL.' }); return; }
  res.json(await saveSlackConnection(res.locals.userId, parsed.data.webhookUrl));
});
slackRouter.post('/test', async (_req, res) => {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    const status = await testSlackConnection(res.locals.userId, controller.signal);
    if (!res.destroyed) res.json(status);
  } finally {
    res.off('close', cancel);
  }
});
slackRouter.delete('/', async (_req, res) => {
  await deleteSlackConnection(res.locals.userId);
  res.status(204).end();
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.destroyed) return;
  if (res.headersSent) { next(new Error('Slack connection request failed.')); return; }
  if (error instanceof SlackDeliveryError) {
    res.status(error.status).json({ error: error.message });
  } else if (error && [400, 413, 415].includes(error.status)) {
    res.status(error.status).json({ error: 'Invalid Slack connection request.' });
  } else {
    res.status(503).json({ error: 'Slack connection is unavailable.' });
  }
};
slackRouter.use(handleError);
