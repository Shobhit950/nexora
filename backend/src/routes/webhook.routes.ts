import express, { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/require-auth';
import { allowWebhookSource, receiveWebhook } from '../webhooks/webhook-receiver';
import {
  createRegistration, createRegistrationSchema, deleteRegistration, getRegistration, listRegistrations,
  RegistrationError, registrationQuerySchema, revokeSigningKey, rotateSigningKey, rotationSchema,
  updateRegistration, updateRegistrationSchema,
} from '../webhooks/webhook-registration';
import { maxWebhookBodyBytes } from '../webhooks/webhook-signature';

const registrationId = z.uuid();
const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) { next(error); return; }
  if (error instanceof RegistrationError) {
    if (error.status === 429) res.set('Retry-After', '60');
    res.status(error.status).json({ error: error.message });
  } else if (error instanceof z.ZodError || error instanceof URIError) {
    res.status(400).json({ error: 'Invalid webhook request.' });
  } else if (typeof error === 'object' && error && 'status' in error &&
      (error.status === 400 || error.status === 413 || error.status === 415)) {
    res.status(error.status).json({ error: 'Invalid webhook body.' });
  } else {
    res.status(503).json({ error: 'Webhook processing is unavailable.' });
  }
};

export const webhookRegistrationsRouter = Router();
webhookRegistrationsRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
webhookRegistrationsRouter.use(requireAuth, express.json({ limit: '8kb', inflate: false }));
webhookRegistrationsRouter.post('/', async (req, res) => {
  res.status(201).json(await createRegistration(res.locals.userId, createRegistrationSchema.parse(req.body)));
});
webhookRegistrationsRouter.get('/', async (req, res) => {
  const { workflowId, offset } = registrationQuerySchema.parse(req.query);
  res.json(await listRegistrations(res.locals.userId, workflowId, offset));
});
webhookRegistrationsRouter.get('/:id', async (req, res) => {
  res.json(await getRegistration(res.locals.userId, registrationId.parse(req.params.id)));
});
webhookRegistrationsRouter.patch('/:id', async (req, res) => {
  res.json(await updateRegistration(res.locals.userId, registrationId.parse(req.params.id), updateRegistrationSchema.parse(req.body)));
});
webhookRegistrationsRouter.delete('/:id', async (req, res) => {
  await deleteRegistration(res.locals.userId, registrationId.parse(req.params.id));
  res.status(204).end();
});
webhookRegistrationsRouter.post('/:id/keys', async (req, res) => {
  const { overlapSeconds } = rotationSchema.parse(req.body);
  res.status(201).json(await rotateSigningKey(res.locals.userId, registrationId.parse(req.params.id), overlapSeconds));
});
webhookRegistrationsRouter.delete('/:id/keys/:keyId', async (req, res) => {
  await revokeSigningKey(res.locals.userId, registrationId.parse(req.params.id), registrationId.parse(req.params.keyId));
  res.status(204).end();
});
webhookRegistrationsRouter.use(handleError);

export const webhookReceiverRouter = Router();
const raw = express.raw({ limit: maxWebhookBodyBytes, inflate: false, type: () => true });
let inFlight = 0;
webhookReceiverRouter.post('/:id', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.locals.webhookStartedAt = performance.now();
  if (!allowWebhookSource(req.socket.remoteAddress ?? 'unknown')) {
    next(new RegistrationError(429, 'Webhook rate limit exceeded.'));
  } else {
    next();
  }
}, raw, async (req, res) => {
  const id = registrationId.safeParse(req.params.id);
  if (!id.success) throw new RegistrationError(401, 'Webhook authentication failed.');
  function header(name: string) {
    const values: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === name) values.push(req.rawHeaders[i + 1] ?? '');
    }
    return values.length <= 1 ? values[0] : values;
  }
  const contentType = header('content-type');
  const contentEncoding = header('content-encoding');
  const signature = header('x-nexora-signature');
  const timestamp = header('x-nexora-timestamp');
  const deliveryId = header('x-nexora-delivery-id');
  const keyId = header('x-nexora-key-id');
  const tallySignature = header('tally-signature');
  if (inFlight >= 32) throw new RegistrationError(429, 'Webhook rate limit exceeded.');
  inFlight++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function startTallyDeadline() {
    const remaining = 9_000 - (performance.now() - Number(res.locals.webhookStartedAt));
    const controller = new AbortController();
    function expire() {
      controller.abort();
      if (!res.destroyed && !res.headersSent) {
        res.status(504).json({ error: 'Webhook processing exceeded its response deadline.' });
      }
    }
    if (remaining <= 0) expire();
    else timer = setTimeout(expire, remaining);
    return controller.signal;
  }
  try {
    const { httpStatus, ...result } = await receiveWebhook(id.data, {
      method: req.method,
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      ...(contentType !== undefined && { contentType }),
      ...(contentEncoding !== undefined && { contentEncoding }),
      ...(tallySignature !== undefined && { tallySignature }),
      signatureHeaders: {
        ...(signature !== undefined && { signature }), ...(timestamp !== undefined && { timestamp }),
        ...(deliveryId !== undefined && { deliveryId }), ...(keyId !== undefined && { keyId }),
      },
    }, startTallyDeadline);
    if (!res.destroyed && !res.headersSent) res.status(httpStatus).json(result);
  } catch (error) {
    if (!res.headersSent) throw error;
  } finally {
    clearTimeout(timer);
    inFlight--;
  }
});
webhookReceiverRouter.use(handleError);
