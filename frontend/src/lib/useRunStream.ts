// Follow a run's events live.
//
// Reads the server-sent event stream; if the connection drops it reconnects from the last
// event it received (`after=<seq>`), so nothing is missed or shown twice. The stream ends
// with an `end` message once the run has finished.

import { useEffect, useRef, useState } from 'react';
import { ApiError, readEventStream } from '@/api/client';
import { runs } from '@/api/endpoints';
import type { RunEvent, RunStatus } from '@/api/types';

export interface RunStream {
  events: RunEvent[];
  status: RunStatus | null;
  done: boolean;
  /** Set while reconnecting after a dropped connection, or when the run is gone. */
  error: Error | null;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

export function useRunStream(runId: string | null): RunStream {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    setEvents([]);
    setStatus(null);
    setDone(false);
    setError(null);
    doneRef.current = false;
    if (!runId) return;

    const controller = new AbortController();
    let last = 0;

    (async () => {
      for (let attempt = 0; !controller.signal.aborted && !doneRef.current; attempt += 1) {
        try {
          await readEventStream(
            runs.streamPath(runId),
            (message) => {
              if (message.event === 'end') {
                doneRef.current = true;
                setDone(true);
                const final = message.data.status;
                if (typeof final === 'string' && final !== 'deleted') setStatus(final as RunStatus);
                return;
              }
              const seq = message.id ?? Number(message.data.seq);
              if (!Number.isFinite(seq) || seq <= last) return;
              last = seq;
              const { seq: _seq, at, ...data } = message.data;
              void _seq;
              const event: RunEvent = { seq, type: message.event, at: String(at ?? ''), data };
              setEvents((previous) => [...previous, event]);
              if (message.event === 'status' && typeof data.status === 'string') setStatus(data.status as RunStatus);
              setError(null);
              attempt = 0;
            },
            controller.signal,
            { after: last },
          );
        } catch (err) {
          if (controller.signal.aborted) return;
          if (err instanceof ApiError && (err.status === 404 || err.status === 401)) {
            setError(err);
            return;
          }
          setError(new Error('Connection lost — reconnecting…'));
        }
        if (!doneRef.current) await sleep(Math.min(1000 * 2 ** attempt, 10_000), controller.signal);
      }
    })();

    return () => controller.abort();
  }, [runId]);

  return { events, status, done, error };
}
