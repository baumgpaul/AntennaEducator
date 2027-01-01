/**
 * Compressed transport for large simulation results.
 *
 * AWS limits a request or response to 6 MB, which a long sweep exceeds as plain
 * JSON. Large results are sent as base64(gzip(JSON)); the backend stores them in
 * the usual format. Counterpart: backend/projects/packed_results.py.
 */
import { frequencySweepFromStudy } from './studySweep';
import type { FrequencySweepResult } from '@/types/api';
import type { ParameterStudyResult } from '@/types/parameterStudy';

type Results = Record<string, unknown>;

/** Results below this size (characters of JSON) are sent as they are. */
export const PACK_THRESHOLD = 1_000_000;

/** Solver values keep 9 significant digits, far below the model's own accuracy. */
function roundDeep(value: unknown): unknown {
  if (typeof value === 'number') return Number.isInteger(value) ? value : Number(value.toPrecision(9));
  if (Array.isArray(value)) return value.map(roundDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, roundDeep(v)]));
  }
  return value;
}

/** The frequency sweep repeats the study's results; loading rebuilds it. */
function withoutRepeatedSweep(results: Results): Results {
  const sweep = results.frequencySweep as FrequencySweepResult | null | undefined;
  const derived = frequencySweepFromStudy(results.parameterStudy as ParameterStudyResult | null | undefined);
  const repeated =
    !!sweep &&
    !!derived &&
    sweep.frequencies.length === derived.frequencies.length &&
    sweep.frequencies.every((f, i) => f === derived.frequencies[i]);
  return repeated ? { ...results, frequencySweep: null } : results;
}

async function pipe(
  data: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter();
  const written = writer.write(data).then(() => writer.close());
  const [buffer] = await Promise.all([new Response(stream.readable).arrayBuffer(), written]);
  return new Uint8Array(buffer);
}

function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const size = 0x8000; // String.fromCharCode takes a limited number of arguments
  for (let i = 0; i < bytes.length; i += size) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + size)));
  }
  return btoa(parts.join(''));
}

/** Packed results, or null if they are small (or the browser cannot compress). */
export async function packResults(results: Results | null | undefined): Promise<string | null> {
  if (!results || typeof CompressionStream === 'undefined') return null;
  if (JSON.stringify(results).length < PACK_THRESHOLD) return null;
  const json = JSON.stringify(withoutRepeatedSweep(results), (key, value) =>
    key === 'antenna_solutions' ? roundDeep(value) : value,
  );
  return toBase64(await pipe(new TextEncoder().encode(json), new CompressionStream('gzip')));
}

export async function unpackResults(packed: string): Promise<Results> {
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const json = await pipe(bytes, new DecompressionStream('gzip'));
  return JSON.parse(new TextDecoder().decode(json)) as Results;
}
