const messages = {
  INVALID_CONFIGURATION: 'The condition configuration is invalid.',
  CONFIGURATION_TOO_LARGE: 'Condition configuration exceeds 16 KiB.',
  UNSUPPORTED_OPERATOR: 'The condition operator is unsupported.',
  GROUP_TOO_DEEP: 'A condition can contain at most five nested group levels.',
  TOO_MANY_CONDITIONS: 'At most 50 comparisons are allowed.',
  INVALID_PATH: 'Use a supported JSON field path.',
  UNSAFE_PATH: 'The field path contains a prohibited property name.',
  PATH_TOO_DEEP: 'A field path can contain at most 24 segments.',
  INVALID_INPUT: 'The workflow input must contain only safe JSON data.',
  INPUT_TOO_DEEP: 'Workflow input exceeds 24 levels of JSON nesting.',
  INPUT_TOO_LARGE: 'Workflow input exceeds 128 KiB.',
  MISSING_FIELD: 'The field required for comparison was not found.',
  TYPE_MISMATCH: 'The field type does not match the comparison value or operator.',
} as const;

export type ConditionErrorCode = keyof typeof messages;

export type ConditionError = {
  code: ConditionErrorCode;
  message: string;
  conditionPath: number[];
};

export function isConditionErrorCode(code: unknown): code is ConditionErrorCode {
  return typeof code === 'string' && Object.hasOwn(messages, code);
}

export function conditionError(code: ConditionErrorCode, conditionPath: number[] = []): ConditionError {
  return { code, message: messages[code], conditionPath };
}
