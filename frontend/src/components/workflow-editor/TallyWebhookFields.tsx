import type { RefObject } from 'react';
import type { TallyField, TallyWebhookConfig } from '../../services/webhookApi';
import { Dropdown } from '../Dropdown';

const fields = [
  ['name', 'Name'],
  ['email', 'Email'],
  ['budget', 'Budget'],
] as const satisfies readonly (readonly [TallyField, string])[];

export function TallyWebhookFields({ id, config, onChange, secretInput, registered, disabled }: {
  id: string;
  config: TallyWebhookConfig;
  onChange: (config: TallyWebhookConfig) => void;
  secretInput: RefObject<HTMLInputElement | null>;
  registered: boolean;
  disabled: boolean;
}) {
  return <div className="editor-field">
    <label htmlFor={id + '-form'}>Tally form ID</label>
    <input id={id + '-form'} value={config.formId} maxLength={128} disabled={disabled}
      onChange={event => onChange({ ...config, formId: event.target.value })} />
    <label htmlFor={id + '-tally-secret'}>{registered ? 'Replace signing secret' : 'Tally signing secret'}</label>
    <input ref={secretInput} id={id + '-tally-secret'} type="password" autoComplete="off" spellCheck={false}
      maxLength={256} disabled={disabled} />
    <p className="editor-panel-hint">{registered ? 'Leave blank to keep the stored secret.' : 'Use the same secret you set in Tally.'}</p>
    {fields.map(([field, label]) => {
      const current = config.mappings[field];
      const inputId = id + '-tally-' + field;
      return <div className="editor-field" key={field}>
        <Dropdown label={label + ' match by'} value={current.by} disabled={disabled}
          options={[{ value: 'key', label: 'Question key' }, { value: 'label', label: 'Exact label' }]}
          onChange={by => onChange({ ...config, mappings: { ...config.mappings, [field]: { by, value: '' } } })} />
        <label htmlFor={inputId}>{label} {current.by === 'key' ? 'question key' : 'field label'}</label>
        <input id={inputId} value={current.value} maxLength={256} disabled={disabled}
          onChange={event => onChange({
            ...config, mappings: { ...config.mappings, [field]: { ...current, value: event.target.value } },
          })} />
      </div>;
    })}
    <p className="editor-panel-hint">Map three distinct questions. Use an exact, unique label or a stable question key. Budget must come from a numeric answer.</p>
  </div>;
}
