export type IntegrationId = 'slack' | 'gmail' | 'resend';

type UnverifiedStatus = 'not-configured' | 'unavailable';

export type IntegrationStatus =
  | { source: 'unverified'; state: UnverifiedStatus }
  | { source: 'backend'; state: UnverifiedStatus | 'connected' | 'configured' | 'verified' | 'needs-attention' };

export type IntegrationDefinition = {
  id: IntegrationId;
  name: string;
  description: string;
  capability: string;
  guidance: { availability: string; title: string; instructions: string };
};

export const integrationCatalog: readonly IntegrationDefinition[] = [
  {
    id: 'slack',
    name: 'Slack',
    description: 'Notify your team in Slack when a workflow reaches an important step.',
    capability: 'Channel notifications',
    guidance: {
      availability: 'Incoming webhook',
      title: 'Setup details',
      instructions: 'Enable incoming webhooks for a Slack app and authorize the channel that should receive workflow notifications.',
    },
  },
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Send workflow emails from a connected Google account.',
    capability: 'Send from your Gmail address',
    guidance: {
      availability: 'Setup unavailable',
      title: 'Setup details',
      instructions: 'When setup opens, sign in through Google OAuth and grant permission to send email from the account you want your workflows to use.',
    },
  },
  {
    id: 'resend',
    name: 'Resend',
    description: 'Deliver transactional messages with the existing Send Email action.',
    capability: 'Templated transactional email',
    guidance: {
      availability: 'Server-managed',
      title: 'Delivery details',
      instructions: 'Your Nexora administrator configures the Resend sending key, an authorized sender, and the delivery mode on the server. Test mode requires approved recipients.',
    },
  },
];

export const integrationStatusFallbacks = {
  slack: { source: 'unverified', state: 'not-configured' },
  gmail: { source: 'unverified', state: 'not-configured' },
  resend: { source: 'unverified', state: 'unavailable' },
} as const satisfies Record<IntegrationId, Extract<IntegrationStatus, { source: 'unverified' }>>;
