import type { WorkflowJsonValue } from '../../db/workflow.types';
import { parseFieldPath, resolveParsedField } from '../../mapping/field-path';
import { isJsonObject, validateMappingJson } from '../../mapping/mapping-json';
import { leadValuesSchema, type LeadValues, type SaveLeadConfig } from '../../validators/save-lead.schema';
import { containsCredential } from '../../validators/workflow-json';

export type LeadWriter = (lead: LeadValues, signal: AbortSignal, deadline?: number) => Promise<string>;

export class SaveLeadError extends Error {}

export async function executeSaveLead(
  input: WorkflowJsonValue,
  config: SaveLeadConfig,
  writeLead: LeadWriter | undefined,
  signal: AbortSignal,
  deadline: number | undefined,
) {
  if (!writeLead) throw new SaveLeadError('Save Lead requires an authorized workflow.');
  signal.throwIfAborted();
  if (validateMappingJson(input)) {
    throw new SaveLeadError('Save Lead requires safe JSON input within the workflow size limits.');
  }

  function readField(path: string) {
    const parsed = parseFieldPath(path);
    if (parsed.ok && !parsed.segments.some(segment => typeof segment === 'string' && containsCredential({ [segment]: null }))) {
      const resolved = resolveParsedField(input, parsed.segments);
      if (resolved.found) return resolved.value;
    }
  }

  const lead = leadValuesSchema.safeParse({
    name: readField(config.namePath), email: readField(config.emailPath), budget: readField(config.budgetPath),
  });
  if (!lead.success) throw new SaveLeadError('Save Lead requires a valid name, email, and nonnegative numeric budget.');

  const id = await writeLead(lead.data, signal, deadline);
  const output = isJsonObject(input) ? input : { input };
  let resultField = 'saveLead';
  for (let suffix = 2; Object.hasOwn(output, resultField); suffix++) resultField = 'saveLead' + suffix;
  return { ...output, [resultField]: { id, status: 'saved' } };
}
