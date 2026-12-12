import { AtSign, ChevronDown, Mail, MailCheck, MessageSquare, Send } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import type { IntegrationDefinition, IntegrationStatus } from '../../integrations/catalog';
import { IntegrationStatusBadge } from './IntegrationStatusBadge';

function SlackMark() {
  return <span className="integration-slack-mark"><i /><i /><i /><i /></span>;
}

const icons = {
  slack: { brand: SlackMark, capability: MessageSquare },
  gmail: { brand: Mail, capability: AtSign },
  resend: { brand: Send, capability: MailCheck },
};

export function IntegrationBrand({ provider }: { provider: IntegrationDefinition['id'] }) {
  const BrandIcon = icons[provider].brand;
  return <span className="integration-brand" aria-hidden="true"><BrandIcon /></span>;
}

export function IntegrationCard({ integration, status, children }: {
  integration: IntegrationDefinition;
  status: IntegrationStatus;
  children?: ReactNode;
}) {
  const titleId = useId();
  const CapabilityIcon = icons[integration.id].capability;
  const { availability, title, instructions } = integration.guidance;

  return (
    <article className="integration-card dashboard-surface" data-provider={integration.id} aria-labelledby={titleId}>
      <div className="integration-card-body">
        <div className="integration-card-top">
          <IntegrationBrand provider={integration.id} />
          <IntegrationStatusBadge status={status} />
        </div>
        <div>
          <h3 id={titleId}>{integration.name}</h3>
          <p className="integration-description">{integration.description}</p>
        </div>
        <p className="integration-capability"><CapabilityIcon size={16} aria-hidden="true" />{integration.capability}</p>
      </div>
      {children}
      <details className="integration-details">
        <summary>
          <span className="integration-detail-title">{title}<span className="sr-only"> for {integration.name}</span></span>
          <span className="integration-availability">{availability}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <p>{instructions}</p>
      </details>
    </article>
  );
}
