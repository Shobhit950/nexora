import { useEffect, useState } from 'react';

type Outcome<T> = { status: 'success'; data: T } | { status: 'error'; error: unknown };
type Request<T> = (signal: AbortSignal) => Promise<T>;

export function useExecutionRequest<T>(request: Request<T>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ request: Request<T>; revision: number; outcome: Outcome<T> }>();

  useEffect(() => {
    const controller = new AbortController();
    request(controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ request, revision, outcome: { status: 'success', data } });
    }, error => {
      if (!controller.signal.aborted) setResult({ request, revision, outcome: { status: 'error', error } });
    });
    return () => controller.abort();
  }, [request, revision]);

  const current = result?.request === request && result.revision === revision ? result.outcome : undefined;
  return {
    status: current?.status ?? 'loading',
    data: current?.status === 'success' ? current.data : undefined,
    error: current?.status === 'error' ? current.error : undefined,
    refresh: () => setRevision(value => value + 1),
  };
}
