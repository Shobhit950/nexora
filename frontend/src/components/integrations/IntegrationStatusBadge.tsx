import { CircleAlert, CircleCheck, CircleDashed, CircleMinus } from 'lucide-react';
import type { IntegrationStatus } from '../../integrations/catalog';

const presentation = {
  'not-configured': { label: 'Not configured', icon: CircleDashed },
  configured: { label: 'Configured · not verified', icon: CircleDashed },
  verified: { label: 'Verified by test', icon: CircleCheck },
  connected: { label: 'Connected', icon: CircleCheck },
  'needs-attention': { label: 'Needs attention', icon: CircleAlert },
  unavailable: { label: 'Status unavailable', icon: CircleMinus },
} as const;

export function IntegrationStatusBadge({ status }: { status: IntegrationStatus }) {
  const { label, icon: Icon } = presentation[status.state];

  return (
    <span className="integration-status" data-status={status.state}>
      <Icon size={14} aria-hidden="true" />
      {label}
    </span>
  );
}
