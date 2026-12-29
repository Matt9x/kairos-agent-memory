import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { TraceEvent, TraceSink } from '../core/types.js';

/**
 * Append-only JSONL trace sink for offline evaluation / latency & blocking
 * statistics. Each event occupies one line and is never interleaved with
 * protocol output.
 */
export function createJsonlTraceSink(
  filePath: string,
  options: { onError?: (error: unknown) => void } = {},
): TraceSink {
  const target = resolve(filePath);
  mkdirSync(dirname(target), { recursive: true });
  return (event: TraceEvent): void => {
    try {
      appendFileSync(target, `${JSON.stringify(event)}\n`, 'utf8');
    } catch (error) {
      // Tracing must never break the memory operation it observes.
      options.onError?.(error);
    }
  };
}

export function composeTraceSinks(...sinks: Array<TraceSink | undefined>): TraceSink | undefined {
  const active = sinks.filter((sink): sink is TraceSink => typeof sink === 'function');
  if (!active.length) return undefined;
  if (active.length === 1) return active[0];
  return (event: TraceEvent): void => {
    for (const sink of active) {
      try {
        sink(event);
      } catch {
        // A broken observer must not affect the observed operation.
      }
    }
  };
}
