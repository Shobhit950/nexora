import { relations, sql } from 'drizzle-orm';
import { type AnyPgColumn, boolean, check, doublePrecision, foreignKey, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import type { ExecutionError, ExecutionStatus, NodeExecutionResult } from '../engine/execution.types';
import type { ExecutionPayloadSummary } from './execution-history.types';
import type { WorkflowEdge, WorkflowNode } from './workflow.types';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
}, (table) => [
  uniqueIndex('users_email_unique').on(sql`lower(${table.email})`),
]);

export type SlackConnectionState = 'configured' | 'verified' | 'needs-attention';

export const slackConnections = pgTable('slack_connections', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  encryptedUrl: text('encrypted_url').notNull(),
  state: varchar('state', { length: 20 }).$type<SlackConnectionState>().default('configured').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
}, table => [
  check('slack_connection_state_valid', sql`(${table.state} = 'configured' and ${table.verifiedAt} is null)
    or (${table.state} = 'verified' and ${table.verifiedAt} is not null) or ${table.state} = 'needs-attention'`),
]);

export const sessions = pgTable('sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  refreshTokenHash: text('refresh_token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('sessions_user_id_idx').on(table.userId),
  index('sessions_expires_at_idx').on(table.expiresAt),
]);

export const workflowStatus = pgEnum('workflow_status', ['draft', 'active', 'inactive']);

export const workflows = pgTable('workflows', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  status: workflowStatus('status').default('draft').notNull(),
  nodes: jsonb('nodes').$type<WorkflowNode[]>().default([]).notNull(),
  edges: jsonb('edges').$type<WorkflowEdge[]>().default([]).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
}, (table) => [
  index('workflows_user_updated_at_idx').on(table.userId, table.updatedAt.desc()),
  uniqueIndex('workflows_id_owner_unique').on(table.id, table.userId),
  index('workflows_status_idx').on(table.status),
  index('workflows_updated_at_idx').on(table.updatedAt.desc()),
  check('workflows_nodes_is_array', sql`jsonb_typeof(${table.nodes}) = 'array'`),
  check('workflows_edges_is_array', sql`jsonb_typeof(${table.edges}) = 'array'`),
]);

export const leads = pgTable('leads', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  workflowId: uuid('workflow_id').notNull(),
  name: varchar('name', { length: 120 }).notNull(),
  email: varchar('email', { length: 254 }).notNull(),
  budget: doublePrecision('budget').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  foreignKey({ name: 'leads_workflow_owner_fk', columns: [t.workflowId, t.userId], foreignColumns: [workflows.id, workflows.userId] }).onDelete('cascade'),
  index('leads_owner_created_idx').on(t.userId, t.createdAt.desc()),
  index('leads_workflow_owner_idx').on(t.workflowId, t.userId),
  check('leads_budget_valid', sql`${t.budget} >= 0 and ${t.budget} < 'Infinity'::double precision`),
]);

export type WebhookFields = Record<string, 'string' | 'number' | 'boolean' | 'null'>;
export type TallyFieldSelector = { by: 'key' | 'label'; value: string };
export type TallyWebhookConfig = {
  formId: string;
  mappings: Record<'name' | 'email' | 'budget', TallyFieldSelector>;
};
export const webhookProvider = pgEnum('webhook_provider', ['nexora', 'tally']);
const webhookTime = (name: string) => timestamp(name, { withTimezone: true });

export const webhookRegistrations = pgTable('webhook_registrations', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  workflowId: uuid('workflow_id').notNull().unique(),
  enabled: boolean('enabled').default(false).notNull(),
  provider: webhookProvider('provider').default('nexora').notNull(),
  tallyConfig: jsonb('tally_config').$type<TallyWebhookConfig>(),
  eventType: varchar('event_type', { length: 64 }).notNull(),
  fields: jsonb('fields').$type<WebhookFields>().notNull(),
  maxBodyBytes: integer('max_body_bytes').notNull(),
  revision: integer('revision').default(0).notNull(),
  createdAt: webhookTime('created_at').defaultNow().notNull(),
  updatedAt: webhookTime('updated_at').defaultNow().notNull(),
}, t => [
  foreignKey({ name: 'webhook_registration_workflow_owner_fk', columns: [t.workflowId, t.userId], foreignColumns: [workflows.id, workflows.userId] }).onDelete('cascade'),
  index('webhook_registrations_owner_idx').on(t.userId),
  check('webhook_body_limit_check', sql`${t.maxBodyBytes} between 32 and 65536`),
  check('webhook_fields_object_check', sql`jsonb_typeof(${t.fields}) = 'object'`),
  check('webhook_provider_config_check', sql`
    (${t.provider} = 'nexora' and ${t.tallyConfig} is null)
    or (${t.provider} = 'tally' and ${t.tallyConfig} is not null and jsonb_typeof(${t.tallyConfig}) = 'object')
  `),
]);

export const webhookSigningKeys = pgTable('webhook_signing_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  webhookId: uuid('webhook_id').notNull().references(() => webhookRegistrations.id, { onDelete: 'cascade' }),
  encryptedSecret: text('encrypted_secret').notNull(),
  activeFrom: webhookTime('active_from').notNull(),
  verifyUntil: webhookTime('verify_until'),
  revokedAt: webhookTime('revoked_at'),
}, t => [index('webhook_signing_keys_registration_idx').on(t.webhookId)]);

export const webhookDeliveryState = pgEnum('webhook_delivery_state', ['claimed', 'rejected', 'success', 'failed', 'cancelled']);
export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: uuid('id').defaultRandom().primaryKey(),
  webhookId: uuid('webhook_id').notNull().references(() => webhookRegistrations.id, { onDelete: 'cascade' }),
  deliveryId: varchar('delivery_id', { length: 64 }).notNull(),
  receivedAt: webhookTime('received_at').notNull(),
  expiresAt: webhookTime('expires_at').notNull(),
  state: webhookDeliveryState('state').default('claimed').notNull(),
  executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
}, t => [
  uniqueIndex('webhook_deliveries_dedupe_idx').on(t.webhookId, t.deliveryId),
  index('webhook_deliveries_expiry_idx').on(t.expiresAt),
  index('webhook_deliveries_execution_idx').on(t.executionId),
]);

export const executionStatus = pgEnum('execution_status',
  ['success', 'failed', 'cancelled'] as const satisfies readonly ExecutionStatus[]);
export const executionSource = pgEnum('execution_source', ['manual', 'webhook', 'schedule']);

function isRedactedPayload(column: AnyPgColumn) {
  return sql`coalesce(
    (${column}->>'type') in ('null', 'boolean', 'number', 'string', 'array', 'object')
    and ${column} = jsonb_build_object('type', ${column}->>'type', 'redacted', true),
    false
  )`;
}

function executionResultChecks(table: {
  status: AnyPgColumn;
  input: AnyPgColumn;
  output: AnyPgColumn;
  errorCode: AnyPgColumn;
  errorMessage: AnyPgColumn;
  durationMs: AnyPgColumn;
}, prefix: 'executions' | 'execution_steps') {
  return [
    check(`${prefix}_input_redacted`, isRedactedPayload(table.input)),
    check(`${prefix}_output_redacted`, sql`${table.output} is null or ${isRedactedPayload(table.output)}`),
    check(`${prefix}_duration_valid`, sql`${table.durationMs} >= 0 and ${table.durationMs} < 'Infinity'::double precision`),
    check(`${prefix}_outcome_consistent`, sql`
      (${table.status} = 'success' and ${table.output} is not null and ${table.errorCode} is null and ${table.errorMessage} is null)
      or (${table.status} <> 'success' and ${table.output} is null and ${table.errorCode} is not null and ${table.errorMessage} is not null)
    `),
  ];
}

export const executions = pgTable('executions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  workflowId: uuid('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  workflowNameSnapshot: varchar('workflow_name_snapshot', { length: 120 }).notNull(),
  source: executionSource('source').default('manual').notNull(),
  status: executionStatus('status').notNull(),
  input: jsonb('input').$type<ExecutionPayloadSummary>().notNull(),
  output: jsonb('output').$type<ExecutionPayloadSummary>(),
  errorCode: varchar('error_code', { length: 64 }).$type<ExecutionError['code']>(),
  errorMessage: varchar('error_message', { length: 160 }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  durationMs: doublePrecision('duration_ms').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('executions_user_started_idx').on(table.userId, table.startedAt.desc(), table.id.desc()),
  index('executions_user_workflow_started_idx').on(table.userId, table.workflowId, table.startedAt.desc(), table.id.desc()),
  index('executions_user_status_started_idx').on(table.userId, table.status, table.startedAt.desc(), table.id.desc()),
  index('executions_workflow_id_idx').on(table.workflowId),
  index('executions_created_at_idx').on(table.createdAt),
  ...executionResultChecks(table, 'executions'),
]);

export const executionSteps = pgTable('execution_steps', {
  id: uuid('id').defaultRandom().primaryKey(),
  executionId: uuid('execution_id').notNull().references(() => executions.id, { onDelete: 'cascade' }),
  nodeId: varchar('node_id', { length: 64 }).notNull(),
  nodeType: varchar('node_type', { length: 64 }).$type<NodeExecutionResult['nodeType']>().notNull(),
  conditionResult: boolean('condition_result'),
  stepOrder: integer('step_order').notNull(),
  status: executionStatus('status').notNull(),
  input: jsonb('input').$type<ExecutionPayloadSummary>().notNull(),
  output: jsonb('output').$type<ExecutionPayloadSummary>(),
  errorCode: varchar('error_code', { length: 64 }).$type<ExecutionError['code']>(),
  errorMessage: varchar('error_message', { length: 160 }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  durationMs: doublePrecision('duration_ms').notNull(),
}, (table) => [
  uniqueIndex('execution_steps_execution_order_unique').on(table.executionId, table.stepOrder),
  check('execution_steps_order_valid', sql`${table.stepOrder} >= 0`),
  check('execution_steps_condition_result_valid', sql`${table.conditionResult} is null or (${table.nodeType} = 'condition' and ${table.status} = 'success')`),
  ...executionResultChecks(table, 'execution_steps'),
]);

const scheduleTimestamp = (name: string) => timestamp(name, { withTimezone: true });

export const workflowSchedules = pgTable('workflow_schedules', {
  id: uuid('id').defaultRandom().primaryKey(),
  workflowId: uuid('workflow_id').notNull().unique(),
  userId: uuid('user_id').notNull(),
  enabled: boolean('enabled').default(false).notNull(),
  revision: uuid('revision').defaultRandom().notNull(),
  nextRunAt: scheduleTimestamp('next_run_at'),
  lastRunAt: scheduleTimestamp('last_run_at'),
  createdAt: scheduleTimestamp('created_at').defaultNow().notNull(),
  updatedAt: scheduleTimestamp('updated_at').defaultNow().notNull(),
}, table => [
  foreignKey({ name: 'workflow_schedules_owner_fk', columns: [table.workflowId, table.userId], foreignColumns: [workflows.id, workflows.userId] }).onDelete('cascade'),
  index('workflow_schedules_due_idx').on(table.nextRunAt, table.id).where(sql`${table.enabled} = true`),
  index('workflow_schedules_owner_idx').on(table.userId),
  check('workflow_schedules_next_run_valid', sql`${table.enabled} = (${table.nextRunAt} is not null)`),
]);

export const scheduleOccurrenceState = pgEnum('schedule_occurrence_state', ['claimed', 'running', 'finished', 'abandoned']);
export const scheduleOccurrences = pgTable('schedule_occurrences', {
  id: uuid('id').defaultRandom().primaryKey(),
  scheduleId: uuid('schedule_id').notNull().references(() => workflowSchedules.id, { onDelete: 'cascade' }),
  revision: uuid('revision').notNull(),
  scheduledAt: scheduleTimestamp('scheduled_at').notNull(),
  claimedAt: scheduleTimestamp('claimed_at').notNull(),
  leaseUntil: scheduleTimestamp('lease_until').notNull(),
  startedAt: scheduleTimestamp('started_at'),
  state: scheduleOccurrenceState('state').default('claimed').notNull(),
  executionId: uuid('execution_id').unique().references(() => executions.id, { onDelete: 'set null' }),
}, table => [
  uniqueIndex('schedule_occurrences_identity_idx').on(table.scheduleId, table.revision, table.scheduledAt),
  uniqueIndex('schedule_occurrences_in_flight_idx').on(table.scheduleId).where(sql`${table.state} in ('claimed', 'running')`),
  index('schedule_occurrences_recovery_idx').on(table.leaseUntil, table.id).where(sql`${table.state} in ('claimed', 'running')`),
]);

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  workflows: many(workflows),
  executions: many(executions),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const workflowsRelations = relations(workflows, ({ one, many }) => ({
  user: one(users, {
    fields: [workflows.userId],
    references: [users.id],
  }),
  executions: many(executions),
}));

export const executionsRelations = relations(executions, ({ one, many }) => ({
  user: one(users, { fields: [executions.userId], references: [users.id] }),
  workflow: one(workflows, { fields: [executions.workflowId], references: [workflows.id] }),
  steps: many(executionSteps),
}));

export const executionStepsRelations = relations(executionSteps, ({ one }) => ({
  execution: one(executions, { fields: [executionSteps.executionId], references: [executions.id] }),
}));
