import { useEffect, useState } from 'react';
import { useDemo } from '../demo/DemoProvider';
import { getSlackStatus, type SlackStatus } from './slackApi';

export function useSlackStatus() {
  const demo = useDemo();
  const inDemo = Boolean(demo);
  const [status, setStatus] = useState<SlackStatus>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (inDemo) return;
    const controller = new AbortController();
    void getSlackStatus(controller.signal).then(value => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [inDemo, revision]);

  function refresh() {
    setLoadFailed(false);
    setLoading(true);
    setRevision(current => current + 1);
  }

  return demo ? { status: demo.slack, setStatus: (value: SlackStatus | undefined) => { if (value) demo.setSlack(value); },
    loading: false, loadFailed: false, refresh: () => {} } : { status, setStatus, loading, loadFailed, refresh };
}
