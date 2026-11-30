import { useId } from 'react';
import { httpHeaderNames, type HttpRequestConfig } from '../../services/workflowApi';
import { Dropdown } from '../Dropdown';
import { prepareHttpRequest, type HttpRequestDraft } from './httpRequestDraft';

const methods = [{ value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' }] as const;
const headerLabels = { accept: 'Accept', 'accept-language': 'Accept-Language', 'content-language': 'Content-Language' } as const;

export function HttpRequestSettings({ draft, onChange, onFinishEdit }: {
  draft: HttpRequestDraft;
  onChange: (data: HttpRequestDraft, field?: string) => void;
  onFinishEdit: () => void;
}) {
  const id = useId();
  const { errors } = prepareHttpRequest(draft);

  function changeMethod(method: HttpRequestConfig['method']) {
    onChange({ ...draft, method });
  }

  return (
    <>
      <div className="editor-field">
        <span>HTTP method</span>
        <Dropdown label="HTTP method" value={draft.method} options={methods} onChange={changeMethod} />
      </div>
      <div className="editor-field">
        <label htmlFor={id + '-url'}>Request URL</label>
        <input id={id + '-url'} type="url" value={draft.url} maxLength={2048} spellCheck={false} autoComplete="off"
          placeholder="https://api.example.com/items" aria-invalid={Boolean(errors.url)}
          aria-describedby={id + '-url-help' + (errors.url ? ' ' + id + '-url-error' : '')}
          onBlur={onFinishEdit} onChange={event => onChange({ ...draft, url: event.target.value }, 'url')} />
        {errors.url && <p id={id + '-url-error'} className="editor-field-error">{errors.url}</p>}
        <p id={id + '-url-help'} className="editor-panel-hint">Public HTTP or HTTPS only. Queries, fragments, URL credentials, custom ports, redirects, and authenticated APIs are unsupported.</p>
      </div>
      <details className="editor-http-headers" open={errors.headers ? true : undefined}>
        <summary>Request headers <small>Optional</small></summary>
        <p className="editor-panel-hint">Only the fields below are allowed. Keep credentials out of header values.</p>
        {httpHeaderNames.map(name => (
          <div className="editor-field" key={name}>
            <label htmlFor={id + '-' + name}>{headerLabels[name]}</label>
            <input id={id + '-' + name} value={draft.headers[name] ?? ''} maxLength={256} autoComplete="off"
              aria-describedby={errors.headers ? id + '-headers-error' : undefined}
              onBlur={onFinishEdit}
              onChange={event => onChange({ ...draft, headers: { ...draft.headers, [name]: event.target.value } }, name)} />
          </div>
        ))}
        {errors.headers && <p id={id + '-headers-error'} className="editor-field-error">{errors.headers}</p>}
      </details>
      {draft.method === 'POST' && <div className="editor-field">
        <label htmlFor={id + '-body'}>JSON request body</label>
        <textarea id={id + '-body'} value={draft.requestBody} rows={5} spellCheck={false}
          aria-invalid={Boolean(errors.requestBody)} aria-describedby={id + '-body-help'}
          onBlur={onFinishEdit} onChange={event => onChange({ ...draft, requestBody: event.target.value }, 'body')} />
        <p id={id + '-body-help'} className={errors.requestBody ? 'editor-field-error' : 'editor-panel-hint'}>
          {errors.requestBody ?? 'Optional. Up to 16 KiB. Keep credentials out of requests.'}
        </p>
      </div>}
      <div className="editor-field">
        <label htmlFor={id + '-timeout'}>Request timeout (ms)</label>
        <input id={id + '-timeout'} type="number" min={1} max={5000} step={1} value={draft.timeoutMs}
          aria-invalid={Boolean(errors.timeoutMs)} aria-describedby={id + '-timeout-help'}
          onBlur={onFinishEdit} onChange={event => onChange({ ...draft, timeoutMs: event.target.value }, 'timeout')} />
        <p id={id + '-timeout-help'} className={errors.timeoutMs ? 'editor-field-error' : 'editor-panel-hint'}>
          {errors.timeoutMs ?? '1–5,000 ms, within the workflow’s five-second deadline.'}
        </p>
      </div>
    </>
  );
}
