import { useEffect, useRef, useState } from 'react';
import { authError } from '../../auth/api';
import { getSchedule, setSchedule, type ScheduleStatus } from '../../services/scheduleApi';

export function useWorkflowSchedule(id: string, workflowVersion: string, savedTrigger: boolean) {
  const [view, setView] = useState<{ workflowVersion: string; status?: ScheduleStatus; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const changing = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    if (!savedTrigger) return;
    const controller = new AbortController();
    let loading = false;
    async function refresh() {
      if (changing.current || loading) return;
      loading = true;
      const before = generation.current;
      try {
        const status = await getSchedule(id, controller.signal);
        if (!controller.signal.aborted && generation.current === before) setView({ workflowVersion, status });
      } catch (failure) {
        if (!controller.signal.aborted && generation.current === before) {
          setView({ workflowVersion, error: authError(failure, 'Unable to read the schedule status.').message });
        }
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 15_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [id, savedTrigger, workflowVersion]);

  async function change(enabled: boolean) {
    if (changing.current || !savedTrigger) return;
    changing.current = true;
    generation.current++;
    setBusy(true);
    setActionError('');
    try {
      const status = await setSchedule(id, enabled ? { enabled, workflowVersion } : { enabled: false });
      setView({ workflowVersion, status });
    } catch (failure) {
      setActionError(authError(failure, 'Unable to update the schedule.').message);
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  const current = savedTrigger && view?.workflowVersion === workflowVersion ? view : undefined;
  return { savedTrigger, status: current?.status, error: actionError || current?.error, busy, change };
}
