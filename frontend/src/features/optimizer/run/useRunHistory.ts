import { useEffect, useRef, useState } from 'react';
import { getHistory, getRun, errorText, type Evaluation, type IterationRecord, type RunDetail, type RunSummary } from '../api';

export const POLL_MS = 3000;

export function isActive(run: RunSummary | null | undefined): boolean {
  return !!run && (run.status === 'queued' || run.status === 'running') && !run.stale;
}

export interface RunHistory {
  detail: RunDetail | null;
  run: RunSummary | null;
  evaluations: Evaluation[];
  iterations: IterationRecord[];
  pareto: number[];
  error: string | null;
  /** Fetch again now (after stop/resume). */
  refresh: () => void;
}

/** A run's setup once, then its history incrementally; polls while the run is going. */
export function useRunHistory(runId: string | null): RunHistory {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [run, setRun] = useState<RunSummary | null>(null);
  const [evaluations, setEvaluations] = useState<Evaluation[]>([]);
  const [iterations, setIterations] = useState<IterationRecord[]>([]);
  const [pareto, setPareto] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const counts = useRef({ e: 0, i: 0 });

  const [loadedFor, setLoadedFor] = useState(runId);
  if (loadedFor !== runId) {
    // another run: start empty (during render, before the effects fetch it)
    setLoadedFor(runId);
    setDetail(null);
    setRun(null);
    setEvaluations([]);
    setIterations([]);
    setPareto([]);
    setError(null);
  }

  useEffect(() => {
    counts.current = { e: 0, i: 0 };
    if (!runId) return;
    let cancelled = false;
    getRun(runId)
      .then((d) => !cancelled && setDetail(d))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [runId]);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        let page;
        for (;;) {
          page = await getHistory(runId, counts.current.e, counts.current.i);
          if (cancelled) return;
          // A resumed run after a crash may have dropped evaluations past its checkpoint
          if (page.total_evaluations < counts.current.e) {
            counts.current = { e: 0, i: 0 };
            setEvaluations([]);
            setIterations([]);
            continue;
          }
          const { evaluations: ne, iterations: ni } = page;
          counts.current = { e: counts.current.e + ne.length, i: counts.current.i + ni.length };
          if (ne.length) setEvaluations((prev) => [...prev, ...ne]);
          if (ni.length) setIterations((prev) => [...prev, ...ni]);
          setPareto(page.pareto);
          setRun(page.run);
          if (!page.more) break;
        }
        setError(null);
        if (isActive(page.run)) timer = setTimeout(load, POLL_MS);
      } catch (e) {
        if (!cancelled) {
          setError(errorText(e));
          timer = setTimeout(load, POLL_MS * 3);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [runId, tick]);

  return { detail, run, evaluations, iterations, pareto, error, refresh: () => setTick((t) => t + 1) };
}
