import { useEffect, useId, useRef, useState } from 'react';
import { api, authError } from '../../auth/api';
import { deleteWebhook, loadWebhook, registerTallyWebhook, registerWebhook, revokeWebhookKey, rotateWebhookKey, updateWebhook,
  type Registration, type SigningSecret, type TallyWebhookConfig, type WebhookPolicy, type WebhookProvider } from '../../services/webhookApi';
import { Dropdown } from '../Dropdown';
import { copyRunJson } from './executionPresentation';
import { TallyWebhookFields } from './TallyWebhookFields';
import { tallyReceiverUrl, tallySettingsError } from './tallyWebhookDraft';

const types = new Set(['string', 'number', 'boolean', 'null']);
const emptyTallyConfig: TallyWebhookConfig = {
  formId: '', mappings: {
    name: { by: 'key', value: '' }, email: { by: 'key', value: '' }, budget: { by: 'key', value: '' },
  },
};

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
  const [selectedProvider, setSelectedProvider] = useState<WebhookProvider>('nexora');
  const [tallyConfig, setTallyConfig] = useState(emptyTallyConfig);
  const [publicOrigin, setPublicOrigin] = useState('');
  const tallySecret = useRef<HTMLInputElement>(null);
  const [eventType, setEventType] = useState('demo.received');
  const [fields, setFields] = useState('{"message":"string"}');
  const [maxBodyBytes, setMaxBodyBytes] = useState('16384');
  const [overlap, setOverlap] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const provider = registration?.provider ?? selectedProvider;
  const isTally = provider === 'tally';

  useEffect(() => {
    const controller = new AbortController();
    loadWebhook(workflowId, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setRegistration(value);
      if (value) {
        setSelectedProvider(value.provider ?? 'nexora');
        if (value.tallyConfig) setTallyConfig(value.tallyConfig);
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
    const limit = Number(maxBodyBytes);
    if (!Number.isInteger(limit) || limit < 32 || limit > 65536) {
      setError('Enter a body limit from 32 to 65,536 bytes.');
      return;
    }
    if (isTally) {
      const replacement = tallySecret.current?.value ?? '';
      const problem = tallySettingsError(tallyConfig, replacement, Boolean(registration));
      if (problem) { setError(problem); return; }
      if (tallySecret.current) tallySecret.current.value = '';
      void change(() => registration
        ? updateWebhook(registration.id, { tallyConfig, maxBodyBytes: limit, ...(replacement && { signingSecret: replacement }) })
        : registerTallyWebhook(workflowId, limit, tallyConfig, replacement));
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(fields); }
    catch { setError('Enter the field schema as a JSON object.'); return; }
    const pairs = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : null;
    if (!pairs || pairs.length > 32 || pairs.some(([name, type]) =>
      !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || /^(constructor|prototype)$/i.test(name) ||
      typeof type !== 'string' || !types.has(type))) {
      setError('Use up to 32 named fields of type string, number, boolean, or null.'); return;
    }
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(eventType)) {
      setError('Enter a valid event name.'); return;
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

  const apiOrigin = new URL(api.defaults.baseURL || '/', location.origin).origin;
  const receiverOrigin = registration?.publicWebhookOrigin || apiOrigin;
  const url = registration && (isTally
    ? tallyReceiverUrl(publicOrigin.trim() || receiverOrigin, registration.receiverPath)
    : new URL(registration.receiverPath, receiverOrigin).href);
  return (
    <section className="editor-webhook" aria-label="Webhook registration">
      <strong>{registration ? registration.enabled ? 'Webhook enabled' : 'Webhook disabled' : 'Webhook unregistered'}</strong>
      <Dropdown label="Webhook provider" value={provider} options={[
        { value: 'nexora', label: 'Nexora Signed Webhook' }, { value: 'tally', label: 'Tally Forms' },
      ]} disabled={busy || Boolean(registration)} onChange={value => { setSelectedProvider(value); setError(''); }} />
      {registration && <p className="editor-panel-hint">To change provider, create a new registration after deleting this one.</p>}
      {isTally && registration && <div className="editor-field">
        <label htmlFor={id + '-public-origin'}>Public HTTPS origin</label>
        <input id={id + '-public-origin'} type="url" value={publicOrigin} placeholder={registration.publicWebhookOrigin} maxLength={256}
          aria-invalid={Boolean(publicOrigin && !url)} onChange={event => setPublicOrigin(event.target.value)} />
        <p className={publicOrigin && !url ? 'editor-field-error' : 'editor-panel-hint'}>
          {publicOrigin && !url ? 'Enter an HTTPS origin without a path, query, or credentials.'
            : registration.publicWebhookOrigin ? 'Uses the configured backend origin unless you enter another HTTPS origin.'
              : 'Enter the public backend origin or a restricted local tunnel origin.'}
        </p>
      </div>}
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
      {isTally ? <TallyWebhookFields id={id} config={tallyConfig} onChange={setTallyConfig}
        secretInput={tallySecret} registered={Boolean(registration)} disabled={busy || Boolean(registration?.enabled)} />
        : <div className="editor-field">
          <label htmlFor={id + '-type'}>Event type</label>
          <input id={id + '-type'} value={eventType} onChange={event => setEventType(event.target.value)} maxLength={64} disabled={busy} />
          <label htmlFor={id + '-fields'}>Required data fields</label>
          <textarea id={id + '-fields'} value={fields} onChange={event => setFields(event.target.value)} rows={3} spellCheck={false} maxLength={4096} disabled={busy} />
          <p className="editor-panel-hint">Use a JSON object of field names and scalar types. Every listed field is required. Additional fields are rejected.</p>
        </div>}
      <div className="editor-field">
        <label htmlFor={id + '-bytes'}>Maximum request bytes</label>
        <input id={id + '-bytes'} type="number" min={32} max={65536} value={maxBodyBytes}
          onChange={event => setMaxBodyBytes(event.target.value)} disabled={busy || (isTally && Boolean(registration?.enabled))} />
      </div>
      <div className="editor-webhook-actions">
        <button type="button" className="editor-button" onClick={savePolicy}
          disabled={busy || (!registration && dirty) || (isTally && Boolean(registration?.enabled))}>
          {registration ? isTally ? 'Save Tally settings' : 'Save event policy' : 'Register webhook'}
        </button>
        {registration && <button type="button" className="editor-button" disabled={busy || (dirty && !registration.enabled)}
          onClick={() => void change(() => updateWebhook(registration.id, { enabled: !registration.enabled }))}>
          {registration.enabled ? 'Disable' : 'Enable'}
        </button>}
      </div>
      {isTally && <details className="editor-http-headers">
        <summary>Set up Tally</summary>
        <p className="editor-panel-hint">In your published Tally form, open Integrations → Webhooks. Paste the public receiver URL and set the same signing secret. Enable the registration in Nexora, then send a test submission.</p>
        {registration?.enabled && <p className="editor-panel-hint">Disable the webhook before editing Tally mappings or replacing its secret.</p>}
      </details>}
      {registration && !isTally && <>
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
      </>}
      {registration && <button type="button" className="editor-button editor-button-danger" disabled={busy} onClick={() => {
        if (window.confirm('Delete this webhook registration and revoke its keys? Execution history will be retained.')) {
          void change(async () => { await deleteWebhook(registration.id); setSecret(undefined); setPublicOrigin(''); });
        }
      }}>Delete registration</button>}
      {error && <p className="editor-field-error" role="alert">{error}</p>}
    </section>
  );
}
