import { useId } from 'react';
import { Dropdown } from '../Dropdown';
import { defaultSchedule, prepareSchedule, scheduleSummary, weekdayLabel, weekdays, type ScheduleDraft } from './scheduleDraft';
import type { useWorkflowSchedule } from './useWorkflowSchedule';

const modes = [
  { value: 'interval', label: 'Interval' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' },
] as const;
const units = [{ value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }] as const;
const dayOptions = weekdays.map(value => ({ value, label: weekdayLabel(value) }));
const timezones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
const labels = { enabled: 'Enabled', disabled: 'Disabled', invalid: 'Needs attention', unconfigured: 'Disabled' };

function ScheduleTimestamp({ value, timezone }: { value: string | null; timezone: string | null }) {
  if (!value) return '—';
  const format = (timeZone: string) => new Intl.DateTimeFormat(undefined, {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(value));
  let text;
  try { text = format(timezone ?? 'UTC'); }
  catch { text = format('UTC'); }
  return <time dateTime={value} title={value}>{text}</time>;
}

export function ScheduleSettings({ data, schedule, dirty, saving, graphValid, onChange, onFinishEdit, simulated = false }: {
  data: ScheduleDraft;
  simulated?: boolean;
  schedule: ReturnType<typeof useWorkflowSchedule>;
  dirty: boolean;
  saving: boolean;
  graphValid: boolean;
  onChange: (draft: ScheduleDraft, field?: string) => void;
  onFinishEdit: () => void;
}) {
  const id = useId();
  const { config, errors } = prepareSchedule(data);
  const { status, savedTrigger, busy, error } = schedule;
  const fields = data.mode === 'interval' ? [{
    key: 'every' as const, label: 'Repeat every', value: data.every, type: 'number',
  }] : [
    { key: 'time' as const, label: 'Local time', value: data.time, type: 'time' },
    { key: 'timezone' as const, label: 'IANA timezone', value: data.timezone, type: 'text' },
  ];

  return (
    <>
      <div className="editor-field">
        <span>Schedule mode</span>
        <Dropdown label="Schedule mode" value={data.mode} options={modes} onChange={mode => onChange(defaultSchedule(mode, data))} />
        {errors.mode && <p className="editor-field-error" role="alert">{errors.mode}</p>}
      </div>
      {data.mode === 'weekly' && <div className="editor-field">
        <span>Weekday</span>
        <Dropdown label="Weekday" value={data.weekday} options={dayOptions} onChange={weekday => onChange({ ...data, weekday })} />
        {errors.weekday && <p className="editor-field-error" role="alert">{errors.weekday}</p>}
      </div>}
      {fields.map(({ key, label, value, type }) => <div className="editor-field" key={key}>
        <label htmlFor={id + key}>{label}</label>
        <input id={id + key} type={type} value={value} spellCheck={false}
          {...(key === 'timezone' && { list: id + '-zones', maxLength: 100, autoComplete: 'off' })}
          {...(key === 'every' && data.mode === 'interval' && { min: 1, max: data.unit === 'minutes' ? 1440 : 168, step: 1 })}
          aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? id + key + '-error' : undefined}
          onChange={event => onChange({ ...data, [key]: event.target.value }, key)} onBlur={onFinishEdit} />
        {key === 'timezone' && <datalist id={id + '-zones'}>{timezones.map(zone => <option key={zone} value={zone} />)}</datalist>}
        {errors[key] && <p className="editor-field-error" id={id + key + '-error'}>{errors[key]}</p>}
      </div>)}
      {data.mode === 'interval' && <div className="editor-field">
        <span>Interval unit</span>
        <Dropdown label="Interval unit" value={data.unit} options={units} onChange={unit => onChange({ ...data, unit })} />
        {errors.unit && <p className="editor-field-error" role="alert">{errors.unit}</p>}
      </div>}
      {config && <p className="editor-panel-hint">{scheduleSummary(config)}</p>}
      {simulated ? <p className="editor-panel-hint">Use Simulate workflow to preview a scheduled run.</p> : <section className="editor-schedule-status" aria-label="Schedule status">
        <p role="status"><strong>{status ? labels[status.state] : !savedTrigger ? 'Disabled' : error ? 'Status unavailable' : 'Loading schedule…'}</strong></p>
        {status?.reason && <p className="editor-panel-hint">{status.reason}</p>}
        {dirty && <p className="editor-panel-hint">Save the workflow to apply schedule changes.</p>}
        {error && <p className="editor-field-error" role="alert">{error}</p>}
        <dl>
          <div><dt>Next execution</dt><dd><ScheduleTimestamp value={status?.nextRunAt ?? null} timezone={status?.timezone ?? null} /></dd></div>
          <div><dt>Last execution</dt><dd><ScheduleTimestamp value={status?.lastRunAt ?? null} timezone={status?.timezone ?? null} /></dd></div>
        </dl>
        <button type="button" className="editor-button" disabled={busy || saving ||
          (!status?.activationEnabled && (!status || status.state !== 'disabled' || dirty || !graphValid))}
          onClick={() => { void schedule.change(!status?.activationEnabled); }}>
          {busy ? 'Updating…' : status?.activationEnabled ? 'Disable schedule' : 'Enable schedule'}
        </button>
      </section>}
    </>
  );
}
