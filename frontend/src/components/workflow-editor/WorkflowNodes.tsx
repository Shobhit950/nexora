import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CaseSensitive, Check, CircleAlert, CircleMinus, Clock, GitBranch, Globe, ListTree, Mail, MessageSquare, Timer, UserRoundPlus, Webhook, Zap } from 'lucide-react';
import { memo, useContext } from 'react';
import { CanvasExecutionContext, runStatusLabel } from './executionPresentation';
import { branchHandles, isTrigger, nodeCatalog, parseDuration, type EditorNode, type NodeKind } from './graph';
import { prepareSchedule, scheduleSummary } from './scheduleDraft';

const icons = { manualTrigger: Zap, webhookTrigger: Webhook, scheduleTrigger: Clock, transform: CaseSensitive, delay: Timer, httpRequest: Globe, mapping: ListTree, condition: GitBranch, saveLead: UserRoundPlus, sendEmail: Mail, sendSlack: MessageSquare };
const number = new Intl.NumberFormat();
const statusIcons = { success: Check, failed: CircleAlert, cancelled: CircleMinus };

export function WorkflowNodeIcon({ kind, size = 19 }: { kind: NodeKind; size?: number }) {
  const Icon = icons[kind];
  return <span className="editor-node-icon" data-kind={kind} aria-hidden="true"><Icon size={size} /></span>;
}

export const WorkflowNodeCard = memo(function WorkflowNodeCard(props: NodeProps<EditorNode>) {
  const { id, type, data, selected, isConnectable } = props;
  const execution = useContext(CanvasExecutionContext);
  const status = execution?.statuses.get(id);
  const StatusIcon = status ? statusIcons[status] : null;
  const { label, description } = nodeCatalog[type];
  const duration = type === 'delay' ? parseDuration(data.durationMs) : null;
  const schedule = type === 'scheduleTrigger' ? prepareSchedule(data).config : undefined;
  const detail = type === 'condition' ? null
    : type === 'transform' ? 'Operation: ' + data.operation
      : type === 'httpRequest' ? data.method + ' · ' + (data.url.trim().replace(/^https?:\/\//i, '') || 'Set a URL')
    : type === 'delay' ? duration === null ? 'Set a valid duration' : number.format(duration) + ' ms'
    : type === 'scheduleTrigger' ? schedule ? scheduleSummary(schedule) : 'Check schedule settings'
    : description;

  return (
    <div className="editor-node-card" data-kind={type} data-selected={Boolean(selected)} data-run-status={status}>
      {/* A disabled hidden input port preserves edges to triggers already saved through the API. */}
      <Handle type="target" position={Position.Left} isConnectable={isConnectable && !isTrigger(type)}
        className={isTrigger(type) ? 'editor-legacy-handle' : undefined} aria-label={label + ' input'} />
      <WorkflowNodeIcon kind={type} />
      <div className="editor-node-label"><strong>{label}</strong>{detail && <span title={type === 'httpRequest' || type === 'scheduleTrigger' ? detail : undefined}>{detail}</span>}</div>
      {status && StatusIcon && <button type="button" className="editor-node-run-status nodrag nopan"
        aria-label={label + ' ' + runStatusLabel[status].toLowerCase() + '. Inspect result'}
        onClick={event => { event.stopPropagation(); execution?.inspect(id); }}>
        <StatusIcon size={14} aria-hidden="true" />
      </button>}
      {type === 'condition' ? branchHandles.map(branch => {
        const top = branch === 'true' ? '28%' : '72%';
        return <span key={branch}>
          <span className="editor-branch-label" data-branch={branch} style={{ top }}>{branch}</span>
          <Handle id={branch} type="source" position={Position.Right} data-branch={branch} style={{ top }} isConnectable={isConnectable}
            aria-label={branch + ' output'} />
        </span>;
      }) : <Handle type="source" position={Position.Right} isConnectable={isConnectable} aria-label={label + ' output'} />}
    </div>
  );
});
