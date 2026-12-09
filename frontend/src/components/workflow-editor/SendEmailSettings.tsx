import { useId } from 'react';
import type { SendEmailConfig } from '../../services/workflowApi';
import { emailSettingsErrors, emailSettingsLimits } from './sendEmailDraft';

const labels = {
  recipientPath: 'Recipient source path', recipientEmail: 'Recipient email address',
  subject: 'Subject template', text: 'Plain-text body template',
};

export function SendEmailSettings({ data, onChange, onFinishEdit }: {
  data: SendEmailConfig;
  onChange: (data: SendEmailConfig, field?: keyof typeof labels) => void;
  onFinishEdit: () => void;
}) {
  const id = useId();
  const errors = emailSettingsErrors(data);
  const { subject, text } = data;
  const recipient = data.recipientMode === 'static'
    ? ['recipientEmail', data.recipientEmail ?? ''] as const
    : ['recipientPath', data.recipientPath] as const;
  const fields = [recipient, ['subject', subject], ['text', text]] as const;

  return <>
    <p className="editor-panel-hint" id={id + '-hint'}>
      Use placeholders such as <code>{'{{name}}'}</code> in the subject and body.
      The server controls delivery mode and sender.
    </p>
    <div className="editor-field">
      <label htmlFor={id + '-recipientMode'}>Recipient mode</label>
      <select id={id + '-recipientMode'} value={data.recipientMode ?? 'dynamic'} onChange={event => {
        onChange(event.target.value === 'static'
          ? { recipientMode: 'static', recipientEmail: '', subject, text }
          : { recipientPath: 'email', subject, text });
      }}>
        <option value="dynamic">Source path</option>
        <option value="static">Fixed email address</option>
      </select>
    </div>
    {fields.map(([field, value]) => {
      const inputId = id + '-' + field;
      const errorId = inputId + '-error';
      const props = {
        id: inputId, value, maxLength: emailSettingsLimits[field], onBlur: onFinishEdit,
        'aria-invalid': Boolean(errors[field]), 'aria-describedby': errors[field] ? errorId : id + '-hint',
      };
      return <div className="editor-field" key={field}>
        <label htmlFor={inputId}>{labels[field]}</label>
        {field === 'text'
          ? <textarea {...props} rows={6} onChange={event => onChange({ ...data, text: event.target.value }, field)} />
          : <input {...props} type={field === 'recipientEmail' ? 'email' : 'text'} spellCheck={field === 'subject'}
            placeholder={field === 'recipientPath' ? 'email' : undefined}
            onChange={event => onChange({ ...data, [field]: event.target.value }, field)} />}
        {errors[field] && <p id={errorId} className="editor-field-error">{errors[field]}</p>}
      </div>;
    })}
  </>;
}
