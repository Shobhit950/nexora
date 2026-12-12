import type { TallyWebhookConfig } from '../../services/webhookApi';

export function tallySettingsError(config: TallyWebhookConfig, secret: string, registered: boolean) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(config.formId)) return 'Enter the Tally form ID.';
  const selectors = Object.values(config.mappings);
  for (const { by, value } of selectors) {
    if (by === 'key' ? !/^[A-Za-z0-9_-]{1,256}$/.test(value)
      : !value.trim() || value.length > 256 || /\p{Cc}/u.test(value)) {
      return 'Enter a valid question key or an exact label for each lead field.';
    }
  }
  if (new Set(selectors.map(({ by, value }) => by + ':' + value)).size !== selectors.length) {
    return 'Map each lead field to a different Tally question.';
  }
  if ((!registered || secret) && (secret.length < 16 || secret.length > 256 ||
    secret.trim() !== secret || /\p{Cc}/u.test(secret))) {
    return 'Enter a signing secret of 16–256 characters without surrounding spaces or control characters.';
  }
}

export function tallyReceiverUrl(origin: string, path: string) {
  if (!URL.canParse(origin)) return;
  const url = new URL(origin);
  if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) {
    return new URL(path, url.origin).href;
  }
}
