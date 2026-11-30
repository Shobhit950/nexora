const messages = {
  CONFIGURATION: 'The HTTP request configuration is invalid.',
  DESTINATION: 'The HTTP request destination is blocked.',
  DNS: 'The HTTP request destination could not be resolved.',
  NETWORK: 'The HTTP connection or response stream failed.',
  REDIRECT: 'HTTP redirects are disabled.',
  RESPONSE_LIMIT: 'The HTTP response exceeds the size limit.',
  RESPONSE_FORMAT: 'The HTTP response format is unsupported or invalid.',
  TIMEOUT: 'The HTTP request exceeded its timeout.',
  ABORTED: 'The HTTP request was cancelled.',
} as const;

export class HttpRequestError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
    this.name = 'HttpRequestError';
  }
}
