import { useId } from 'react';
import type { SendEmailConfig } from '../../services/workflowApi';
import { emailSettingsErrors, emailSettingsLimits } from './sendEmailDraft';

const labels = { recipientPath: 'Recipient source path', subject: 'Subject template', text: 'Plain-text body template' };

export function SendEmailSettings({ data, onChange, onFinishEdit }: {
  data: SendEmailConfig;
  onChange: (field: keyof SendEmailConfig, value: string) => void;
  onFinishEdit: () => void;
}) {
  const id = useId();
  const errors = emailSettingsErrors(data);

  return <>
    <p className="editor-panel-hint" id={id + '-hint'}>
      Use a field path such as <code>email</code> and placeholders such as <code>{'{{name}}'}</code>.
      Sending mode and sender are set on the server.
    </p>
    {(['recipientPath', 'subject', 'text'] as const).map(field => {
      const inputId = id + '-' + field;
      const errorId = inputId + '-error';
      const props = {
        id: inputId, value: data[field], maxLength: emailSettingsLimits[field], onBlur: onFinishEdit,
        'aria-invalid': Boolean(errors[field]), 'aria-describedby': errors[field] ? errorId : id + '-hint',
      };
      return <div className="editor-field" key={field}>
        <label htmlFor={inputId}>{labels[field]}</label>
        {field === 'text'
          ? <textarea {...props} rows={6} onChange={event => onChange(field, event.target.value)} />
          : <input {...props} spellCheck={field === 'subject'} onChange={event => onChange(field, event.target.value)} />}
        {errors[field] && <p id={errorId} className="editor-field-error">{errors[field]}</p>}
      </div>;
    })}
  </>;
}
