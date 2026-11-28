import { DynamoRepo, type Repo } from './lib/db.js';
import { type CredentialStore, SsmCredentialStore } from './lib/credentials.js';
import { fetchLibraryList } from './lib/library/catalog.js';
import { createLibraryClient } from './lib/library/client.js';
import { mapLimit, refreshAccount } from './lib/refresh.js';
import type { Library, LibraryClient } from './lib/types.js';

export interface ScrapeEvent {
  sub?: string;
  accountId?: string;
  /** Only rebuild the cached library list; leave the cards alone. */
  catalogOnly?: boolean;
}

interface ScrapeDeps {
  repo: Repo;
  creds: CredentialStore;
  library: LibraryClient;
  /** Receives the ids to leave out; replaceable in tests. */
  fetchCatalog?: (excluded: string[]) => Promise<Library[]>;
}

/** Re-reads the library list and caches it. A failure keeps the previous cache. */
export async function refreshCatalog(
  repo: Repo,
  fetchCatalog: (excluded: string[]) => Promise<Library[]> = (excluded) =>
    fetchLibraryList(fetch, excluded),
) {
  try {
    const libraries = await fetchCatalog(await repo.getExcludedLibraries());
    await repo.putLibraryCatalog({ libraries, fetchedAt: new Date().toISOString() });
    return libraries.length;
  } catch (e) {
    console.error('catalog refresh failed', (e as Error).name);
    return 0;
  }
}

export async function runScrape(deps: ScrapeDeps, event: ScrapeEvent) {
  if (event.catalogOnly) return { libraries: await refreshCatalog(deps.repo, deps.fetchCatalog) };

  let targets: { sub: string; id: string }[];
  if (event.sub) {
    const accounts = await deps.repo.listAccounts(event.sub);
    targets = accounts
      .filter((a) => !event.accountId || a.id === event.accountId)
      .map((a) => ({ sub: event.sub!, id: a.id }));
  } else {
    targets = (await deps.repo.listAllAccounts()).map((x) => ({ sub: x.sub, id: x.account.id }));
  }
  // The daily run (no sub) also refreshes the library list, without delaying the cards.
  const catalog = event.sub ? undefined : refreshCatalog(deps.repo, deps.fetchCatalog);
  await mapLimit(targets, 3, (t) => refreshAccount(deps, t.sub, t.id));
  await catalog;
  return { refreshed: targets.length };
}

export const handler = (event: ScrapeEvent) =>
  runScrape(
    {
      repo: new DynamoRepo(process.env.TABLE_NAME!),
      creds: new SsmCredentialStore(),
      library: createLibraryClient(),
    },
    event ?? {},
  );
