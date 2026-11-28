import { CircleCheck, CircleMinus, CircleX } from 'lucide-react';
import type { ExecutionStatus } from '../../services/executionHistoryApi';
import { runStatusLabel } from '../workflow-editor/executionPresentation';
import './executionStatus.css';

const statusIcons = {
  success: CircleCheck,
  failed: CircleX,
  cancelled: CircleMinus,
} as const;

export function ExecutionStatusBadge({ status }: { status: ExecutionStatus }) {
  const Icon = statusIcons[status];
  return <span className="execution-status-badge" data-status={status}><Icon size={13} aria-hidden="true" />{runStatusLabel[status]}</span>;
}
