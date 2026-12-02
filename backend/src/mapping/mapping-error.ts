import { z } from 'zod';

const messages = {
  INVALID_PATH: 'Use a supported JSON field path.',
  UNSAFE_PATH: 'The path contains a prohibited property name.',
  PATH_TOO_DEEP: 'A path can contain at most 24 segments.',
  INVALID_CONFIGURATION: 'The mapping configuration is invalid.',
  CONFIGURATION_TOO_LARGE: 'The mapping configuration exceeds 32 KiB.',
  TOO_MANY_MAPPINGS: 'At most 50 mapping rules are allowed.',
  DUPLICATE_TARGET: 'Multiple mapping rules write the same target.',
  TARGET_CONFLICT: 'The target overlaps another target or an existing non-object value.',
  MISSING_SOURCE: 'The source field was not found.',
  INVALID_INPUT: 'The input must contain only safe JSON data.',
  INPUT_TOO_DEEP: 'Input JSON exceeds 24 levels of nesting.',
  INPUT_TOO_LARGE: 'Input JSON exceeds 128 KiB.',
  MERGE_REQUIRES_OBJECT: 'Merge mode requires a JSON object. Use replace mode for other root values.',
  OUTPUT_TOO_DEEP: 'Mapped JSON exceeds 24 levels of nesting.',
  OUTPUT_TOO_LARGE: 'Mapped JSON exceeds 128 KiB.',
} as const;

type MappingErrorCode = keyof typeof messages;

export const mappingErrorSchema = z.strictObject({
  code: z.custom<MappingErrorCode>(code => typeof code === 'string' && Object.hasOwn(messages, code)),
  message: z.string(),
  ruleIndex: z.number().int().nonnegative().optional(),
  field: z.enum(['source', 'target']).optional(),
});
export type MappingError = z.infer<typeof mappingErrorSchema>;

export function mappingError(code: MappingErrorCode, context: Pick<MappingError, 'ruleIndex' | 'field'> = {}): MappingError {
  return { code, message: messages[code], ...context };
}
