import { Router } from 'express';
import {
  getExecutionController, handleExecutionHistoryError, listExecutionsController,
} from '../controllers/execution-history.controller';
import { requireAuth } from '../middleware/require-auth';

export const executionHistoryRouter = Router();

executionHistoryRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
executionHistoryRouter.use(requireAuth);
executionHistoryRouter.get('/', listExecutionsController);
executionHistoryRouter.get('/:id', getExecutionController);
executionHistoryRouter.use(handleExecutionHistoryError);
