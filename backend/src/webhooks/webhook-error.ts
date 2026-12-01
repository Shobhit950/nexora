const messages = {
  METHOD_NOT_ALLOWED: 'Webhook requests must use POST.',
  UNSUPPORTED_CONTENT_TYPE: 'Webhook requests must use uncompressed UTF-8 JSON.',
  BODY_TOO_LARGE: 'Webhook body exceeds the 64 KiB limit.',
  INVALID_BODY: 'Webhook body is not valid UTF-8 JSON.',
  INVALID_EVENT: 'Webhook event must have a valid type and a safe JSON object as data.',
  MISSING_SIGNATURE: 'Webhook signature is required.',
  MALFORMED_SIGNATURE: 'Webhook signature has an invalid format.',
  UNSUPPORTED_VERSION: 'Webhook signature version is unsupported.',
  INVALID_SIGNATURE: 'Webhook signature could not be verified.',
  INVALID_TIMESTAMP: 'Webhook timestamp is missing or malformed.',
  EXPIRED_TIMESTAMP: 'Webhook timestamp has expired.',
  FUTURE_TIMESTAMP: 'Webhook timestamp is too far in the future.',
  INVALID_DELIVERY_ID: 'Webhook delivery ID is missing or malformed.',
  INVALID_KEY: 'Webhook signing key is unavailable.',
  INVALID_CONFIGURATION: 'Webhook verification is misconfigured.',
  DUPLICATE_DELIVERY: 'Webhook delivery was already accepted.',
  DELIVERY_STORE_UNAVAILABLE: 'Webhook delivery could not be recorded.',
} as const;

export class WebhookError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = 'WebhookError';
  }
}
