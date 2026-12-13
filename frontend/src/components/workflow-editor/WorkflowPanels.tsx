import { ArrowRight, CircleDot, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Fragment, useId, useState } from 'react';
import { Dropdown } from '../Dropdown';
import { HttpRequestSettings } from './HttpRequestSettings';
import { maxSlackText, slackTextError } from './sendEmailDraft';
import { SendEmailSettings } from './SendEmailSettings';
import { ScheduleSettings } from './ScheduleSettings';
import type { useWorkflowSchedule } from './useWorkflowSchedule';
import { WebhookSettings } from './WebhookSettings';
import {
  branchHandles, isValidConnection, MAX_EDGES, MAX_NODES, NODE_DRAG_TYPE, nodeCatalog, operations, parseDuration, parseNodeSettings, validLeadPath,
  type ConnectionEndpoints, type EditorGraph, type EditorNode, type NodeKind,
} from './graph';
import { WorkflowNodeIcon } from './WorkflowNodes';

const kinds = Object.keys(nodeCatalog) as NodeKind[];
const operationLabels = { trim: 'Trim whitespace', uppercase: 'Uppercase', lowercase: 'Lowercase' };
const operationOptions = operations.map(value => ({ value, label: operationLabels[value] }));
const branchOptions = branchHandles.map(value => ({ value, label: value === 'true' ? 'True' : 'False' }));

export function NodePalette({ count, onAdd, availableKinds = kinds }: { count: number; availableKinds?: readonly NodeKind[]; onAdd: (kind: NodeKind) => void }) {
  const disabled = count >= MAX_NODES;
  return (
    <section className="editor-panel editor-palette" aria-labelledby="editor-library-title">
      <div className="editor-panel-header"><h2 id="editor-library-title">Node palette</h2><span>{count}/{MAX_NODES}</span></div>
      <p className="editor-panel-hint">Drag or choose a node to add it.</p>
      <div className="editor-palette-list">
        {availableKinds.map(kind => {
          const { label, description } = nodeCatalog[kind];
          return (
            <button key={kind} type="button" className="editor-palette-option" draggable={!disabled} disabled={disabled}
              aria-label={'Add ' + label} onClick={() => onAdd(kind)}
              onDragStart={event => {
                event.dataTransfer.setData(NODE_DRAG_TYPE, kind);
                event.dataTransfer.effectAllowed = 'copy';
              }}>
              <WorkflowNodeIcon kind={kind} size={17} />
              <span className="editor-palette-copy"><strong>{label}</strong><small>{description}</small></span>
              <Plus size={15} className="editor-add-icon" aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {disabled && <p className="editor-panel-hint">Node limit reached.</p>}
    </section>
  );
}

function Connections({ node, graph, onConnect }: {
  node: EditorNode; graph: EditorGraph; onConnect: (connection: ConnectionEndpoints) => void;
}) {
  const [target, setTarget] = useState('');
  const [branch, setBranch] = useState<'true' | 'false'>('true');
  const sourceHandle = node.type === 'condition' ? branch : null;
  const targets = graph.nodes.flatMap((candidate, index) => (
    isValidConnection({ source: node.id, target: candidate.id, sourceHandle }, graph)
      ? [{ value: candidate.id, label: nodeCatalog[candidate.type].label + ' - Node ' + (index + 1) }] : []
  ));
  const available = targets.some(option => option.value === target);
  if (graph.edges.length >= MAX_EDGES) return <p className="editor-panel-hint">Connection limit reached.</p>;
  if (!targets.length && node.type !== 'condition') return null;

  return (
    <div className="editor-node-connect">
      <h3>Connect to a node</h3>
      {node.type === 'condition' && <Dropdown label="Condition output" value={branch} options={branchOptions}
        onChange={value => { setBranch(value); setTarget(''); }} />}
      <Dropdown label="Connection target" value={available ? target : ''} disabled={!targets.length}
        options={[{ value: '', label: targets.length ? 'Choose a node' : 'No available target' }, ...targets]} onChange={setTarget} />
      <button type="button" className="editor-button" disabled={!available} onClick={() => {
        onConnect({ source: node.id, target, sourceHandle });
        setTarget('');
      }}>
        <ArrowRight size={16} aria-hidden="true" /> Connect
      </button>
    </div>
  );
}

export function NodeInspector({ graph, workflowId, dirty, schedule, demo = false, onUpdate, onConnect, onRemove, onFinishEdit }: {
  graph: EditorGraph;
  workflowId: string;
  demo?: boolean;
  dirty: boolean;
  schedule?: { model: ReturnType<typeof useWorkflowSchedule>; saving: boolean; graphValid: boolean };
  onFinishEdit: () => void;
  onUpdate: (node: EditorNode, group?: string) => void;
  onConnect: (connection: ConnectionEndpoints) => void;
  onRemove: () => void;
}) {
  const inputId = useId();
  const selectedNodes = graph.nodes.filter(node => node.selected);
  const selectedEdges = graph.edges.filter(edge => edge.selected);
  const count = selectedNodes.length + selectedEdges.length;
  const node = count === 1 ? selectedNodes[0] : undefined;
  const edge = count === 1 ? selectedEdges[0] : undefined;
  const invalidDuration = node?.type === 'delay' && parseDuration(node.data.durationMs) === null;
  const jsonSettings = node?.type === 'mapping' || node?.type === 'condition' ? parseNodeSettings(node.type, node.data.json) : undefined;
  const slackError = node?.type === 'sendSlack' ? slackTextError(node.data.text) : undefined;
  const jsonError = jsonSettings && 'error' in jsonSettings ? jsonSettings.error : undefined;

  return (
    <section className="editor-panel editor-inspector" aria-labelledby="editor-settings-title">
      <div className="editor-panel-header"><h2 id="editor-settings-title">Settings</h2><SlidersHorizontal size={16} aria-hidden="true" /></div>
      {node ? <Fragment key={node.id}>
        <div className="editor-settings-node">
          <WorkflowNodeIcon kind={node.type} />
          <div><strong>{nodeCatalog[node.type].label}</strong><small>Node {graph.nodes.indexOf(node) + 1}</small></div>
        </div>
        {node.type === 'manualTrigger' && <p className="editor-panel-hint">This node marks the starting point for a manually triggered workflow. Connect its output to the next step.</p>}
        {demo && node.type === 'webhookTrigger' && <p className="editor-panel-hint">Use Simulate workflow to supply a sample form event.</p>}
        {!demo && node.type === 'webhookTrigger' && <WebhookSettings key={'webhook-' + workflowId} workflowId={workflowId} dirty={dirty} />}
        {node.type === 'scheduleTrigger' && schedule && <ScheduleSettings data={node.data} schedule={schedule.model} simulated={demo}
          dirty={dirty} saving={schedule.saving} graphValid={schedule.graphValid} onFinishEdit={onFinishEdit}
          onChange={(data, field) => onUpdate({ ...node, data }, field && 'schedule-' + node.id + '-' + field)} />}
        {node.type === 'transform' && (
          <div className="editor-field">
            <span>Operation</span>
            <Dropdown label="Transform operation" value={node.data.operation} options={operationOptions}
              onChange={operation => onUpdate({ ...node, data: { operation } })} />
            {!operations.includes(node.data.operation) && (
              <p className="editor-field-error" role="alert">Choose Trim whitespace, Uppercase, or Lowercase.</p>
            )}
          </div>
        )}
        {node.type === 'delay' && (
          <div className="editor-field">
            <label htmlFor={inputId}>Duration (ms)</label>
            <input id={inputId} type="number" min={1} max={60000} step={1} value={node.data.durationMs}
              aria-describedby={inputId + '-hint'} aria-invalid={invalidDuration} onBlur={onFinishEdit}
              onChange={event => onUpdate({ ...node, data: { durationMs: event.target.value } })} />
            <p id={inputId + '-hint'} className={invalidDuration ? 'editor-field-error' : 'editor-panel-hint'}>
              Enter a whole number from 1 to 60,000.
            </p>
          </div>
        )}
        {node.type === 'httpRequest' && <HttpRequestSettings draft={node.data} onFinishEdit={onFinishEdit}
          onChange={(data, field) => onUpdate({ ...node, data }, field && 'http-' + node.id + '-' + field)} />}
        {node.type === 'sendEmail' && <SendEmailSettings data={node.data} onFinishEdit={onFinishEdit}
          onChange={(data, field) => onUpdate({ ...node, data }, field && 'email-' + node.id + '-' + field)} />}
        {node.type === 'sendSlack' && <div className="editor-field">
          <label htmlFor={inputId}>Message text</label>
          <textarea id={inputId} rows={6} maxLength={maxSlackText} value={node.data.text}
            aria-invalid={Boolean(slackError)} aria-describedby={inputId + '-hint'} onBlur={onFinishEdit}
            onChange={event => onUpdate({ ...node, data: { text: event.target.value } }, 'slack-' + node.id)} />
          <p id={inputId + '-hint'} className={slackError ? 'editor-field-error' : 'editor-panel-hint'}>
            {slackError ?? 'Use placeholders such as {{name}}. The message goes to the channel connected in Integrations.'}
          </p>
        </div>}
        {node.type === 'saveLead' && <>
          <p className="editor-panel-hint">Enter paths such as <code>data.email</code>. The budget field must contain a nonnegative number.</p>
          {([['namePath', 'Name'], ['emailPath', 'Email'], ['budgetPath', 'Budget']] as const).map(([field, label]) => {
            const id = inputId + '-' + field;
            const invalid = !validLeadPath(node.data[field]);
            return <div className="editor-field" key={field}>
              <label htmlFor={id}>{label} source path</label>
              <input id={id} value={node.data[field]} maxLength={256} spellCheck={false}
                aria-invalid={invalid} aria-describedby={invalid ? id + '-error' : undefined} onBlur={onFinishEdit}
                onChange={event => onUpdate({ ...node, data: { ...node.data, [field]: event.target.value } }, id)} />
              {invalid && <p id={id + '-error'} className="editor-field-error">Enter a valid source field path.</p>}
            </div>;
          })}
        </>}
        {(node.type === 'mapping' || node.type === 'condition') && <div className="editor-field">
          <label htmlFor={inputId}>{nodeCatalog[node.type].label} configuration (JSON)</label>
          <textarea id={inputId} rows={8} spellCheck={false} value={node.data.json} aria-describedby={inputId + '-hint'}
            aria-invalid={Boolean(jsonError)} onBlur={onFinishEdit}
            onChange={event => onUpdate({ ...node, data: { json: event.target.value } }, 'json-' + node.id)} />
          <p id={inputId + '-hint'} className={jsonError ? 'editor-field-error' : 'editor-panel-hint'}>
            {jsonError ?? (node.type === 'mapping' ? 'Set source and target field paths. Use replace to output only mapped fields.'
              : 'Use an operator such as greaterThan and a numeric value without quotes. An unconnected selected output ends the run.')}
          </p>
        </div>}
        <Connections node={node} graph={graph} onConnect={onConnect} />
      </Fragment> : edge ? (
        <p className="editor-panel-hint">{edge.sourceHandle ? `Condition output ${edge.sourceHandle}.` : 'Connection selected.'} Use the button below to remove it.</p>
      ) : count ? (
        <p className="editor-panel-hint">{count} items selected. Select one node to edit its settings.</p>
      ) : (
        <div className="editor-inspector-empty"><CircleDot size={23} aria-hidden="true" /><p>Select a node to see its settings.</p></div>
      )}
      {count > 0 && (
        <button className="editor-button editor-delete-selection" type="button" onClick={onRemove}>
          <Trash2 size={16} aria-hidden="true" />{node ? 'Delete node' : edge ? 'Delete connection' : 'Delete selected'}
        </button>
      )}
    </section>
  );
}
