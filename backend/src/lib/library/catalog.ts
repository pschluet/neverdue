import type { Library } from '../types.js';
import { type Fetch, LIBRARY_ID, UA, libraryGateway } from './client.js';

export const SELECT_LIBRARY_URL = 'https://test.bibliocommons.com/info/select_library';

export const DEFAULT_LIBRARY: Library = {
  id: 'palatinelibrary',
  name: 'Palatine Library District',
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Reads the options of the select_library page. */
export function parseLibraryList(html: string): Library[] {
  const out: Library[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<option\s+value="([^"]*)"[^>]*>([^<]*)<\/option>/g)) {
    const id = decode(m[1] ?? '').trim();
    const name = decode(m[2] ?? '').trim();
    if (!LIBRARY_ID.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/** Where several sites share a name (kids, teens, summer...), shows the subdomain to tell them apart. */
export function labelDuplicates(libraries: Library[]): Library[] {
  const counts = new Map<string, number>();
  for (const l of libraries) counts.set(l.name, (counts.get(l.name) ?? 0) + 1);
  return libraries
    .map((l) => ((counts.get(l.name) ?? 0) > 1 ? { id: l.id, name: `${l.name} (${l.id})` } : l))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every library BiblioCommons lists, minus the ones we've found dead. One request, no per-library
 * checks: the gateway blocks callers that burst, so a library is only checked when someone picks it.
 */
export async function fetchLibraryList(
  f: Fetch = fetch,
  excluded: string[] = [],
): Promise<Library[]> {
  const res = await f(SELECT_LIBRARY_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`select_library failed (${res.status})`);
  const list = parseLibraryList(await res.text());
  // A broken page must never replace a good cache.
  if (list.length < 100) throw new Error('select_library returned too few libraries');
  const skip = new Set(excluded);
  skip.delete(DEFAULT_LIBRARY.id);
  const kept = list.filter((l) => !skip.has(l.id));
  return labelDuplicates(
    kept.some((l) => l.id === DEFAULT_LIBRARY.id) ? kept : [...kept, DEFAULT_LIBRARY],
  );
}

export type LibraryProbe = 'alive' | 'dead' | 'unknown';

/**
 * One request to the library's gateway: 404 (unknown) or 410 (disabled) means it's gone. Anything
 * else, including blocks, errors and timeouts, is "unknown" so an outage can never exclude a library.
 */
export async function probeLibrary(libraryId: string, f: Fetch = fetch): Promise<LibraryProbe> {
  if (libraryId === DEFAULT_LIBRARY.id) return 'alive';
  try {
    const res = await f(`${libraryGateway(libraryId)}/checkouts?accountId=1`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404 || res.status === 410) return 'dead';
    return res.status === 401 ? 'alive' : 'unknown';
  } catch {
    return 'unknown';
  }
}
