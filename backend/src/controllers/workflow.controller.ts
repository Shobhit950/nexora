import type { ErrorRequestHandler, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import type { ExecutionError } from '../engine/execution.types';
import type { AuthLocals } from '../middleware/require-auth';
import { getWorkflowSchedule, setWorkflowSchedule, WorkflowScheduleError } from '../scheduling/schedule.service';
import {
  createWorkflow, deleteWorkflow, getWorkflow, InvalidWorkflowGraphError, listWorkflows, updateWorkflow,
} from '../services/workflow.service';
import { ExecutionPersistenceError, runWorkflow } from '../services/workflow-run.service';
import { runWorkflowSchema } from '../validators/workflow-run.validator';
import {
  createWorkflowSchema, listWorkflowsSchema, updateWorkflowSchema, workflowParamsSchema,
} from '../validators/workflow.validator';

type AuthResponse = Response<unknown, AuthLocals>;
const scheduleChangeSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({ enabled: z.literal(true), workflowVersion: z.iso.datetime() }),
]);

const runErrorStatus: Record<ExecutionError['code'], number> = {
  INVALID_INPUT: 400,
  INVALID_TRANSFORM_INPUT: 400,
  INVALID_GRAPH: 422,
  TIMEOUT: 504,
  ABORTED: 200,
  INVALID_TIMEOUT: 500,
  NODE_EXECUTION_FAILED: 500,
};

export async function createWorkflowController(req: Request, res: AuthResponse) {
  const workflow = await createWorkflow(res.locals.userId, createWorkflowSchema.parse(req.body));
  res.status(201).json(workflow);
}

export async function listWorkflowsController(req: Request, res: AuthResponse) {
  res.json(await listWorkflows(res.locals.userId, listWorkflowsSchema.parse(req.query)));
}

export async function getWorkflowController(req: Request, res: AuthResponse) {
  const { id } = workflowParamsSchema.parse(req.params);
  const workflow = await getWorkflow(res.locals.userId, id);
  if (!workflow) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.json(workflow);
}

export async function updateWorkflowController(req: Request, res: AuthResponse) {
  const { id } = workflowParamsSchema.parse(req.params);
  const workflow = await updateWorkflow(res.locals.userId, id, updateWorkflowSchema.parse(req.body));
  if (!workflow) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.json(workflow);
}

export async function getWorkflowScheduleController(req: Request, res: AuthResponse) {
  res.set('Cache-Control', 'no-store');
  const { id } = workflowParamsSchema.parse(req.params);
  const status = await getWorkflowSchedule(res.locals.userId, id);
  if (!status) res.status(404).json({ error: 'Workflow not found' });
  else res.json(status);
}

export async function setWorkflowScheduleController(req: Request, res: AuthResponse) {
  res.set('Cache-Control', 'no-store');
  const { id } = workflowParamsSchema.parse(req.params);
  const status = await setWorkflowSchedule(res.locals.userId, id, scheduleChangeSchema.parse(req.body));
  if (!status) res.status(404).json({ error: 'Workflow not found' });
  else res.json(status);
}

export async function runWorkflowController(req: Request, res: AuthResponse) {
  res.set('Cache-Control', 'no-store');
  const { id } = workflowParamsSchema.parse(req.params);
  const { input } = runWorkflowSchema.parse(req.body);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);

  try {
    const report = await runWorkflow(res.locals.userId, id, input, controller.signal);
    if (res.destroyed) return;
    if (!report) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }

    res.status(report.status === 'success' ? 200 : runErrorStatus[report.error.code]).json(report);
  } catch (error) {
    if (!(error instanceof ExecutionPersistenceError)) throw error;

    console.error('Execution history save failed');
    if (res.destroyed) return;
    const { report, message } = error;
    if (report.status === 'cancelled' && report.error.code === 'TIMEOUT') {
      res.status(504).json({ ...report, historyError: message });
      return;
    }
    res.status(500).json({ error: message });
  } finally {
    res.off('close', abort);
  }
}

export async function deleteWorkflowController(req: Request, res: AuthResponse) {
  const { id } = workflowParamsSchema.parse(req.params);
  if (!await deleteWorkflow(res.locals.userId, id)) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }
  res.status(204).end();
}

export const handleWorkflowError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof ZodError) {
    const fields = [...new Set(error.issues.map(issue => issue.path.join('.') || 'request'))];
    res.status(400).json({ error: 'Invalid workflow request', fields });
    return;
  }
  if (error instanceof InvalidWorkflowGraphError) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (error instanceof WorkflowScheduleError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  if (error instanceof Error && 'status' in error) {
    if (error.status === 413) {
      res.status(413).json({ error: 'Workflow request is too large' });
      return;
    }
    if (error.status === 400) {
      res.status(400).json({ error: 'Invalid workflow request' });
      return;
    }
    if (error.status === 415) {
      res.status(415).json({ error: 'Unsupported workflow request encoding' });
      return;
    }
  }

  console.error('Workflow request failed');
  res.status(500).json({ error: 'Unable to process workflow request' });
};
