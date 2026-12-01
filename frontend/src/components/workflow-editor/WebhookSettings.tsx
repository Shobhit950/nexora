import { useEffect, useId, useState } from 'react';
import { api, authError } from '../../auth/api';
import { deleteWebhook, loadWebhook, registerWebhook, revokeWebhookKey, rotateWebhookKey, updateWebhook,
  type Registration, type SigningSecret, type WebhookPolicy } from '../../services/webhookApi';
import { copyRunJson } from './executionPresentation';

const types = new Set(['string', 'number', 'boolean', 'null']);

function Copy({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState('');
  return <><button type="button" className="editor-button" onClick={async event => {
    const ok = await copyRunJson(value, event.currentTarget);
    setFeedback(ok ? 'Copied.' : 'Copy unavailable. Select and copy the value.');
  }}>Copy {label}</button><small role="status">{feedback}</small></>;
}

export function WebhookSettings({ workflowId, dirty }: { workflowId: string; dirty: boolean }) {
  const id = useId();
  const [registration, setRegistration] = useState<Registration | null>();
  const [secret, setSecret] = useState<SigningSecret>();
  const [eventType, setEventType] = useState('demo.received');
  const [fields, setFields] = useState('{"message":"string"}');
  const [maxBodyBytes, setMaxBodyBytes] = useState('16384');
  const [overlap, setOverlap] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadWebhook(workflowId, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setRegistration(value);
      if (value) {
        setEventType(value.eventType);
        setFields(JSON.stringify(value.fields, null, 2));
        setMaxBodyBytes(String(value.maxBodyBytes));
      }
    }, failure => {
      if (!controller.signal.aborted) setError(authError(failure, 'Unable to load webhook settings.').message);
    });
    return () => controller.abort();
  }, [workflowId, attempt]);

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setRegistration(await loadWebhook(workflowId));
    } catch (failure) {
      setError(authError(failure, 'Unable to update the webhook.').message);
    } finally { setBusy(false); }
  }

  function savePolicy() {
    let parsed: unknown;
    try { parsed = JSON.parse(fields); }
    catch { setError('Enter the field schema as a JSON object.'); return; }
    const pairs = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : null;
    const limit = Number(maxBodyBytes);
    if (!pairs || pairs.length > 32 || pairs.some(([name, type]) =>
      !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || /^(constructor|prototype)$/i.test(name) ||
      typeof type !== 'string' || !types.has(type))) {
      setError('Use up to 32 named fields of type string, number, boolean, or null.'); return;
    }
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(eventType) || !Number.isInteger(limit) || limit < 32 || limit > 65536) {
      setError('Enter a valid event name and a body limit from 32 to 65,536 bytes.'); return;
    }
    const policy = { eventType, fields: Object.fromEntries(pairs), maxBodyBytes: limit } as WebhookPolicy;
    void change(async () => {
      if (registration) await updateWebhook(registration.id, policy);
      else setSecret(await registerWebhook(workflowId, policy));
    });
  }

  if (registration === undefined) return error
    ? <div className="editor-webhook"><p className="editor-field-error" role="alert">{error}</p>
      <button type="button" className="editor-button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>Retry</button></div>
    : <p className="editor-panel-hint" role="status">Loading webhook settings…</p>;

  const url = registration && new URL(registration.receiverPath, new URL(api.defaults.baseURL || '/', location.origin)).href;
  return (
    <section className="editor-webhook" aria-label="Webhook registration">
      <strong>{registration ? registration.enabled ? 'Webhook enabled' : 'Webhook disabled' : 'Webhook unregistered'}</strong>
      {url && <div className="editor-webhook-url"><code>{url}</code><Copy value={url} label="URL" /></div>}
      {dirty && <p className="editor-panel-hint">Save your graph before registering or enabling the webhook.</p>}
      {secret && (
        <div className="editor-webhook-secret">
          <strong>Save this signing secret now</strong>
          <p className="editor-panel-hint">This secret is shown once. Store it in your sender’s secret manager.</p>
          <p>Key ID <code>{secret.keyId}</code></p><code>{secret.signingSecret}</code>
          <div className="editor-webhook-actions"><Copy key={secret.keyId} label="secret" value={secret.signingSecret} />
            <button type="button" className="editor-button" onClick={() => setSecret(undefined)}>Dismiss secret</button></div>
        </div>
      )}
      <div className="editor-field">
        <label htmlFor={id + '-type'}>Event type</label>
        <input id={id + '-type'} value={eventType} onChange={event => setEventType(event.target.value)} maxLength={64} disabled={busy} />
        <label htmlFor={id + '-fields'}>Required data fields</label>
        <textarea id={id + '-fields'} value={fields} onChange={event => setFields(event.target.value)} rows={3} spellCheck={false} maxLength={4096} disabled={busy} />
        <p className="editor-panel-hint">Use a JSON object of field names and scalar types. Every listed field is required. Additional fields are rejected.</p>
        <label htmlFor={id + '-bytes'}>Maximum request bytes</label>
        <input id={id + '-bytes'} type="number" min={32} max={65536} value={maxBodyBytes} onChange={event => setMaxBodyBytes(event.target.value)} disabled={busy} />
      </div>
      <div className="editor-webhook-actions">
        <button type="button" className="editor-button" onClick={savePolicy} disabled={busy || (!registration && dirty)}>
          {registration ? 'Save event policy' : 'Register webhook'}
        </button>
        {registration && <button type="button" className="editor-button" disabled={busy || (dirty && !registration.enabled)}
          onClick={() => void change(() => updateWebhook(registration.id, { enabled: !registration.enabled }))}>
          {registration.enabled ? 'Disable' : 'Enable'}
        </button>}
      </div>
      {registration && <>
        <details className="editor-http-headers">
          <summary>Signing instructions</summary>
          <p className="editor-panel-hint">POST uncompressed JSON containing <code>type</code> and <code>data</code>. Send the exact bytes signed with Nexora HMAC-SHA256. Include the key ID, Unix timestamp, delivery ID, and signature in the four <code>X-Nexora-*</code> headers. See <code>docs/WEBHOOK_TRIGGER.md</code> for the signed format and local helper.</p>
        </details>
        <details className="editor-http-headers">
          <summary>Manage signing keys</summary>
          <label className="editor-webhook-overlap"><input type="checkbox" checked={overlap} onChange={event => setOverlap(event.target.checked)} /> Keep the old key valid for up to five minutes</label>
          <button type="button" className="editor-button" disabled={busy || Boolean(secret)} onClick={() => void change(async () => {
            setSecret(await rotateWebhookKey(registration.id, overlap ? 300 : 0));
          })}>Rotate signing key</button>
          <ul>{registration.keys.map(key => <li key={key.id}>
            <code>{key.id}</code>
            <small>{key.revokedAt ? 'Revoked' : key.verifyUntil ? 'Expires ' + new Date(key.verifyUntil).toLocaleString() : 'Current'}</small>
            {!key.revokedAt && <button type="button" className="editor-button" disabled={busy} onClick={() => {
              if (window.confirm('Revoke this signing key immediately?')) void change(async () => {
                await revokeWebhookKey(registration.id, key.id);
                if (secret?.keyId === key.id) setSecret(undefined);
              });
            }}>Revoke key</button>}
          </li>)}</ul>
        </details>
        <button type="button" className="editor-button editor-button-danger" disabled={busy} onClick={() => {
          if (window.confirm('Delete this webhook registration and revoke its keys? Execution history will be retained.')) {
            void change(async () => { await deleteWebhook(registration.id); setSecret(undefined); });
          }
        }}>Delete registration</button>
      </>}
      {error && <p className="editor-field-error" role="alert">{error}</p>}
    </section>
  );
}
