import { useEffect, useState } from 'react';
import { getSlackStatus, type SlackStatus } from './slackApi';

export function useSlackStatus() {
  const [status, setStatus] = useState<SlackStatus>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getSlackStatus(controller.signal).then(value => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  function refresh() {
    setLoadFailed(false);
    setLoading(true);
    setRevision(current => current + 1);
  }

  return { status, setStatus, loading, loadFailed, refresh };
}
