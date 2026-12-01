import type { Connection, Edge, Node, XYPosition } from '@xyflow/react';
import type { Workflow, WorkflowEdge, WorkflowNode } from '../../services/workflowApi';
import type { WorkflowJson } from '../../services/workflowExecution';
import { hydrateHttpRequest, prepareHttpRequest, type HttpRequestDraft } from './httpRequestDraft';

export const MAX_NODES = 100;
export const MAX_EDGES = 200;
export const GRID_SPACING = 20;
export const MAX_COORDINATE = 1_000_000;
export const NODE_DRAG_TYPE = 'application/nexora-workflow-node';

export type NodeKind = WorkflowNode['type'];
export type TransformOperation = Extract<WorkflowNode, { type: 'transform' }>['data']['operation'];
export const operations = ['trim', 'uppercase', 'lowercase'] as const satisfies readonly TransformOperation[];

export const nodeCatalog = {
  manualTrigger: { label: 'Manual Trigger', description: 'Start when triggered manually', color: '#c5a0fc' },
  webhookTrigger: { label: 'Webhook Trigger', description: 'Start from a signed event', color: '#d0a5fa' },
  transform: { label: 'Transform', description: 'Change the format of text', color: '#91ddef' },
  delay: { label: 'Delay', description: 'Wait for a set duration', color: '#f0bc84' },
  httpRequest: { label: 'HTTP Request', description: 'Call a public HTTP endpoint', color: '#a4b6ff' },
} satisfies Record<NodeKind, { label: string; description: string; color: string }>;

type DraftNode = Exclude<WorkflowNode, { type: 'delay' | 'httpRequest' }>
  | (Omit<Extract<WorkflowNode, { type: 'delay' }>, 'data'> & { data: { durationMs: string } })
  | (Omit<Extract<WorkflowNode, { type: 'httpRequest' }>, 'data'> & { data: HttpRequestDraft });

export type EditorNode = Node & DraftNode;
type StoredHandles = Pick<WorkflowEdge, 'sourceHandle' | 'targetHandle'>;
export type EditorEdge = Edge<{ storedHandles: StoredHandles }, NonNullable<WorkflowEdge['type']>>;
export type EditorGraph = { nodes: EditorNode[]; edges: EditorEdge[] };
export type ConnectionEndpoints = Pick<Connection, 'source' | 'target'>;

export function isNodeKind(value: string): value is NodeKind {
  return Object.hasOwn(nodeCatalog, value);
}

export const isTrigger = (type: NodeKind | undefined) => type === 'manualTrigger' || type === 'webhookTrigger';

function newGraphId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function createNode(type: NodeKind, position: XYPosition): EditorNode {
  const base = { id: newGraphId(), position, ariaLabel: nodeCatalog[type].label, selected: true };
  switch (type) {
    case 'manualTrigger': return { ...base, type, data: {} };
    case 'webhookTrigger': return { ...base, type, data: {} };
    case 'transform': return { ...base, type, data: { operation: 'trim' } };
    case 'delay': return { ...base, type, data: { durationMs: '1000' } };
    case 'httpRequest': return { ...base, type, data: hydrateHttpRequest({ method: 'GET', url: '' }) };
  }
}

export function createEdge({ source, target }: ConnectionEndpoints): EditorEdge {
  return { id: newGraphId(), source, target, type: 'smoothstep', className: 'editor-edge-new' };
}

export function connectionError({ source, target }: ConnectionEndpoints, { nodes, edges }: EditorGraph) {
  if (edges.length >= MAX_EDGES) return 'Remove a connection before adding another. The limit is 200.';
  return endpointError(source, target, new Map(nodes.map(node => [node.id, node.type]))) ??
    (edges.some(edge => edge.source === source && edge.target === target)
      ? 'These nodes already have a connection in this direction.' : undefined);
}

function endpointError(source: string, target: string, kinds: ReadonlyMap<string, NodeKind>) {
  if (!kinds.has(source) || !kinds.has(target)) return 'Each connection must link two existing nodes.';
  if (source === target) return 'A node cannot connect to itself.';
  if (isTrigger(kinds.get(target))) return 'Triggers have no input. Connect to a node with an input port.';
}

export function isValidConnection(connection: ConnectionEndpoints, graph: EditorGraph) {
  return connectionError(connection, graph) === undefined;
}

export function hydrateGraph(workflow: Workflow): EditorGraph {
  return {
    nodes: workflow.nodes.map(node => {
      if (!isNodeKind(node.type)) throw new Error('This workflow contains a node type this editor cannot open.');
      const ariaLabel = nodeCatalog[node.type].label;
      if (node.type === 'delay') return { ...node, ariaLabel, data: { durationMs: String(node.data.durationMs) } };
      if (node.type === 'httpRequest') return { ...node, ariaLabel, data: hydrateHttpRequest(node.data) };
      return { ...node, ariaLabel };
    }),
    // The editor shows one port per direction. Preserve handle IDs from existing API graphs on save.
    edges: workflow.edges.map(({ sourceHandle, targetHandle, ...edge }) => ({
      ...edge,
      data: { storedHandles: {
        ...(sourceHandle !== undefined && { sourceHandle }),
        ...(targetHandle !== undefined && { targetHandle }),
      } },
    })),
  };
}

export function graphDraft({ nodes, edges }: EditorGraph) {
  return {
    nodes: nodes.map((node): DraftNode => {
      const { id, type, data, position: { x, y } } = node;
      const base = { id, position: { x, y } };
      switch (type) {
        case 'manualTrigger': return { ...base, type, data: {} };
        case 'webhookTrigger': return { ...base, type, data: {} };
        case 'transform': return { ...base, type, data: { operation: data.operation } };
        case 'delay': return { ...base, type, data: { durationMs: data.durationMs } };
        case 'httpRequest': return { ...base, type, data };
      }
    }),
    edges: edges.map(({ id, source, target, type, data }): WorkflowEdge => ({
      id, source, target, ...data?.storedHandles, ...(type !== undefined && { type }),
    })),
  };
}

export function parseDuration(value: string) {
  const duration = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(duration) && duration >= 1 && duration <= 60_000
    ? duration : null;
}

function sortJsonKeys(value: WorkflowJson): WorkflowJson {
  if (Array.isArray(value)) return value.map(sortJsonKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortJsonKeys(value[key])]));
}

export function graphSignature(draft: ReturnType<typeof graphDraft>) {
  const byId = (left: { id: string }, right: { id: string }) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  // Array order and equivalent duration formatting do not change the saved graph.
  return JSON.stringify({
    nodes: [...draft.nodes].sort(byId).map(node => {
      if (node.type === 'delay') return { ...node, data: { durationMs: parseDuration(node.data.durationMs) ?? node.data.durationMs } };
      if (node.type === 'httpRequest') {
        const config = prepareHttpRequest(node.data).config;
        if (!config) return node;
        // PostgreSQL JSONB does not preserve object key order.
        const { requestBody, ...settings } = config;
        return { ...node, data: { ...settings, ...(requestBody !== undefined && { requestBody: sortJsonKeys(requestBody) }) } };
      }
      return node;
    }),
    edges: [...draft.edges].sort(byId),
  });
}

const validGraphId = /^[A-Za-z0-9_.-]{1,64}$/;

function edgeRoute(edge: WorkflowEdge) {
  return JSON.stringify([edge.source, edge.target, edge.sourceHandle ?? null, edge.targetHandle ?? null]);
}

export function prepareGraph(draft: ReturnType<typeof graphDraft>, savedEdges: WorkflowEdge[] = []): { graph: Pick<Workflow, 'nodes' | 'edges'> } | { error: string } {
  if (draft.nodes.length > MAX_NODES || draft.edges.length > MAX_EDGES) {
    return { error: 'A workflow can have up to 100 nodes and 200 connections.' };
  }

  const kinds = new Map<string, NodeKind>();
  const nodes: WorkflowNode[] = [];
  for (const node of draft.nodes) {
    const { x, y } = node.position;
    if (!validGraphId.test(node.id) || kinds.has(node.id)) return { error: 'Each node needs a valid, unique ID.' };
    if (![x, y].every(value => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE)) {
      return { error: 'Move nodes within the allowed canvas bounds before saving.' };
    }
    kinds.set(node.id, node.type);
    if (node.type === 'delay') {
      const durationMs = parseDuration(node.data.durationMs);
      if (durationMs === null) return { error: 'Each Delay node needs a whole number from 1 to 60,000 ms.' };
      nodes.push({ ...node, data: { durationMs } });
    } else if (node.type === 'httpRequest') {
      const { config, errors } = prepareHttpRequest(node.data);
      if (!config) return { error: 'HTTP Request. ' + Object.values(errors).find(Boolean) };
      nodes.push({ ...node, data: config });
    } else {
      if (node.type === 'transform' && !operations.includes(node.data.operation)) {
        return { error: 'Choose a valid operation for every Transform node.' };
      }
      nodes.push(node);
    }
  }

  const edgeIds = new Set<string>();
  const savedRoutes = new Map(savedEdges.map(edge => [edge.id, edgeRoute(edge)]));
  const routeCounts = new Map<string, number>();
  for (const edge of draft.edges) {
    if (!validGraphId.test(edge.id) || edgeIds.has(edge.id)) return { error: 'Each connection needs a valid, unique ID.' };
    if (!kinds.has(edge.source) || !kinds.has(edge.target)) return { error: 'Each connection must link two existing nodes.' };
    edgeIds.add(edge.id);
    const route = edgeRoute(edge);
    routeCounts.set(route, (routeCounts.get(route) ?? 0) + 1);
  }
  for (const edge of draft.edges) {
    const route = edgeRoute(edge);
    // Preserve previously saved connections the backend accepts, including legacy trigger inputs.
    if (savedRoutes.get(edge.id) !== route) {
      const problem = endpointError(edge.source, edge.target, kinds);
      if (problem) return { error: problem };
      if ((routeCounts.get(route) ?? 0) > 1) return { error: 'Remove duplicate connections between the same ports before saving.' };
    }
  }

  const graph = { nodes, edges: draft.edges };
  if (new TextEncoder().encode(JSON.stringify(graph)).length > 102_400) {
    return { error: 'This workflow is too large to save. Remove some connections and try again.' };
  }
  return { graph };
}

// Advisory execution checks. Draft serialization and the server remain authoritative.
export function executionGraphHint(draft: ReturnType<typeof graphDraft>, savedEdges: WorkflowEdge[]) {
  const prepared = prepareGraph(draft, savedEdges);
  if ('error' in prepared) return prepared.error;
  const { nodes, edges } = prepared.graph;
  const triggers = nodes.filter(node => isTrigger(node.type));
  if (!triggers.length) return 'Add a Manual Trigger or Webhook Trigger.';
  if (triggers.length > 1) return 'Keep one trigger and remove the extras.';
  if (triggers[0].type === 'webhookTrigger' && nodes.some(node => node.type === 'httpRequest')) {
    return 'Remove HTTP Request nodes from webhook workflows.';
  }

  const next = new Map<string, string>();
  const incoming = new Set<string>();
  const triggerId = triggers[0].id;
  for (const { source, target } of edges) {
    if (target === triggerId) return 'Remove the connection into the trigger.';
    if (next.has(source) || incoming.has(target)) return 'Connect nodes in a single path without branches or merges.';
    next.set(source, target);
    incoming.add(target);
  }
  const visited = new Set<string>();
  for (const node of nodes) {
    if (incoming.has(node.id)) continue;
    for (let id: string | undefined = node.id; id !== undefined; id = next.get(id)) visited.add(id);
  }
  if (visited.size !== nodes.length) return 'Remove the circular connection to make the workflow executable.';
  if (incoming.size !== nodes.length - 1) return 'Connect every node in one path starting from the trigger.';
}
