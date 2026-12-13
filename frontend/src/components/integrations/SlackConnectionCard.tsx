import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useDemo } from '../../demo/DemoProvider';
import { authError } from '../../auth/api';
import type { IntegrationDefinition } from '../../integrations/catalog';
import { disconnectSlack, getSlackStatus, saveSlackConnection, sendSlackTest, type SlackStatus } from '../../services/slackApi';
import { useSlackStatus } from '../../services/useSlackStatus';
import { IntegrationCard } from './IntegrationCard';

const disconnected: SlackStatus = { state: 'not-configured', verifiedAt: null };

export function SlackConnectionCard({ integration }: { integration: IntegrationDefinition }) {
  const demo = useDemo();
  const { status, setStatus, loading, loadFailed, refresh } = useSlackStatus();
  const [mode, setMode] = useState<'edit' | 'disconnect'>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const configured = status !== undefined && status.state !== 'not-configured';

  useEffect(() => {
    const element = dialog.current;
    if (!mode || !element) return;
    element.showModal();
    return () => element.close();
  }, [mode]);

  function close() {
    if (input.current) input.current.value = '';
    setMode(undefined);
    setFeedback(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      if (mode === 'disconnect') {
        if (!demo) await disconnectSlack();
        setStatus(disconnected);
      } else {
        const webhookUrl = input.current?.value ?? '';
        setStatus(demo ? { state: 'configured', verifiedAt: null } : await saveSlackConnection(webhookUrl));
      }
      close();
      setFeedback({ error: false, text: demo ? 'Simulated Slack connection updated.' : mode === 'disconnect' ? 'Slack disconnected.' : 'Slack connection saved. Send a test to verify it.' });
    } catch (error) {
      setFeedback({ error: true, text: authError(error, 'Unable to update the Slack connection.').message });
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true);
    setFeedback(undefined);
    try {
      setStatus(demo ? { state: 'verified', verifiedAt: new Date().toISOString() } : await sendSlackTest());
      setFeedback({ error: false, text: demo ? 'Simulated test passed for the sample Slack channel.' : 'Slack accepted the test message. Check your selected channel.' });
    } catch (error) {
      if (!demo) setStatus(await getSlackStatus().catch(() => undefined));
      setFeedback({ error: true, text: authError(error, 'Slack did not confirm the test. Check your connection and try again.').message });
    } finally {
      setBusy(false);
    }
  }

  const message = feedback && <p role={feedback.error ? 'alert' : 'status'} className="integration-feedback" data-error={feedback.error}>{feedback.text}</p>;
  return <IntegrationCard integration={integration} status={status ? { source: 'backend', state: status.state } : { source: 'unverified', state: 'unavailable' }}>
    <div className="integration-actions integration-connection-actions">
      {loading ? <p role="status">Checking Slack connection…</p> : status ? <>
        <button className="integrations-workflows-link" type="button" disabled={busy} onClick={() => { setFeedback(undefined); setMode('edit'); }}>
          {configured ? 'Update connection' : 'Connect Slack'}
        </button>
        {configured && <>
          <button className="integrations-workflows-link" type="button" disabled={busy} onClick={() => void testConnection()}>{demo ? 'Simulate test message' : 'Send test message'}</button>
          <button className="integrations-workflows-link" type="button" disabled={busy} onClick={() => { setFeedback(undefined); setMode('disconnect'); }}>Disconnect</button>
        </>}
      </> : <button className="integrations-workflows-link" type="button" onClick={() => {
        setFeedback(undefined);
        refresh();
      }}>Retry status</button>}
    </div>
    {loadFailed && <p role="alert" className="integration-feedback" data-error="true">Unable to read Slack connection status.</p>}
    {status?.verifiedAt && <p className="integration-feedback">{demo ? 'Last simulated test' : 'Last successful test'} <time dateTime={status.verifiedAt}>{new Date(status.verifiedAt).toLocaleString()}</time></p>}
    {!mode && message}
    {mode && <dialog ref={dialog} className="integration-slack-dialog" aria-labelledby={id + '-title'}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <form onSubmit={event => void submit(event)}>
        <h3 id={id + '-title'}>{mode === 'disconnect' ? 'Disconnect Slack?' : configured ? 'Update Slack connection' : 'Connect Slack'}</h3>
        {mode === 'disconnect' ? <p>Workflows that send Slack messages will need a new connection.</p> : demo ? <p>Use the sample channel #sales-demo. This configuration stays in this browser.</p> : <>
          <p>Create a Slack app, enable Incoming Webhooks, then add a webhook and authorize the channel.</p>
          <label htmlFor={id + '-url'}>Slack Incoming Webhook URL</label>
          <input ref={input} id={id + '-url'} type="password" autoComplete="off" spellCheck={false} required maxLength={320} disabled={busy} />
        </>}
        {message}
        <div className="integration-actions">
          <button className="integrations-workflows-link" type="button" disabled={busy} onClick={close}>Cancel</button>
          <button className="integrations-workflows-link" type="submit" disabled={busy}>
            {busy ? 'Working…' : mode === 'disconnect' ? 'Disconnect Slack' : demo ? 'Save sample connection' : 'Save webhook'}
          </button>
        </div>
      </form>
    </dialog>}
  </IntegrationCard>;
}
