import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import { createApi, REFRESH_COOLDOWN_MS } from '../src/api.js';
import { MemoryCredentialStore } from '../src/lib/credentials.js';
import { MemoryRepo, libraryFor } from '../src/lib/db.js';
import type { LibraryProbe } from '../src/lib/library/catalog.js';
import { MemoryUserDirectory } from '../src/lib/users.js';
import { runScrape } from '../src/scrape.js';
import {
  DEFAULT_PREFS,
  type Library,
  type LibraryClient,
  type LibrarySession,
  LoginError,
} from '../src/lib/types.js';

const SECRET_PIN = 'sekret-pin-9876';

function session(): LibrarySession {
  return {
    getCheckouts: async () => [
      {
        checkoutId: 'c1',
        title: 'T',
        author: '',
        format: '',
        dueDate: '2026-12-01',
        status: 'OUT',
        timesRenewed: 0,
        renewable: true,
        fines: 0,
      },
    ],
    getFees: async () => ({ total: 0, items: [] }),
    renew: async (ids) =>
      ids.map((checkoutId) => ({ checkoutId, ok: true, dueDate: '2026-12-15', timesRenewed: 1 })),
  };
}
const loginLibraries: string[] = [];
const named = { givenName: 'Test', familyName: 'User' };

const library: LibraryClient = {
  async login({ pin }, libraryId) {
    loginLibraries.push(libraryId);
    if (pin === 'wrong')
      throw new LoginError('The card number or PIN is incorrect', 'bad-credentials');
    return session();
  },
};

function setup(
  opts: {
    noLibrary?: boolean;
    fetchLibraryList?: (excluded: string[]) => Promise<Library[]>;
    probeLibrary?: (id: string) => Promise<LibraryProbe>;
  } = {},
) {
  const repo = new MemoryRepo();
  const creds = new MemoryCredentialStore();
  const users = new MemoryUserDirectory();
  const invoked: unknown[] = [];
  let clock = new Date('2026-11-24T12:00:00Z');
  const api = createApi({
    repo,
    creds,
    library,
    users,
    adminEmails: ['Admin@Example.com'],
    invokeScraper: async (p) => void invoked.push(p),
    fetchLibraryList: opts.fetchLibraryList,
    probeLibrary: opts.probeLibrary ?? (async () => 'alive'),
    now: () => clock,
  });
  const call = async (
    sub: string,
    method: string,
    path: string,
    body?: unknown,
    email = `${sub}@example.com`,
  ) => {
    // Most tests are about cards, so every caller starts with a library chosen.
    if (!opts.noLibrary && !(await repo.getLibrary(sub)))
      await repo.putLibrary(sub, 'palatinelibrary');
    const res = (await api({
      rawPath: path,
      body: body === undefined ? undefined : JSON.stringify(body),
      isBase64Encoded: false,
      requestContext: { http: { method }, authorizer: { jwt: { claims: { sub, email } } } },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer)) as {
      statusCode: number;
      body: string;
    };
    return { status: res.statusCode, text: res.body, json: JSON.parse(res.body || 'null') };
  };
  return {
    repo,
    creds,
    users,
    invoked,
    call,
    tick: (ms: number) => (clock = new Date(clock.getTime() + ms)),
  };
}

const newAccount = { displayName: 'Kids', username: '21234000011234', pin: SECRET_PIN };

describe('api', () => {
  it('rejects requests without a verified sub', async () => {
    const { call } = setup();
    expect((await call('', 'GET', '/api/loans')).status).toBe(401);
  });

  it('rejects bad library credentials without storing anything', async () => {
    const { call, creds, repo } = setup();
    const r = await call('u1', 'POST', '/api/accounts', { ...newAccount, pin: 'wrong' });
    expect(r.status).toBe(400);
    expect(creds.map.size).toBe(0);
    expect(await repo.listAccounts('u1')).toHaveLength(0);
  });

  it('adds an account, masks the card and never returns credentials', async () => {
    const { call, creds } = setup();
    const add = await call('u1', 'POST', '/api/accounts', newAccount);
    expect(add.status).toBe(201);
    expect(add.json.account.maskedCard).toBe('•••• 1234');
    const list = await call('u1', 'GET', '/api/loans');
    expect(list.json.loans).toHaveLength(1);
    for (const text of [add.text, list.text]) {
      expect(text).not.toContain(SECRET_PIN);
      expect(text).not.toContain('21234000011234');
    }
    expect(creds.map.size).toBe(1);
  });

  it('never logs credentials', async () => {
    const spies = (['log', 'error', 'warn', 'info'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const { call } = setup();
    await call('u1', 'POST', '/api/accounts', { ...newAccount, pin: 'wrong' });
    await call('u1', 'POST', '/api/accounts', newAccount);
    await call('u1', 'POST', '/api/accounts', { displayName: '' });
    expect(JSON.stringify(spies.flatMap((s) => s.mock.calls))).not.toContain(SECRET_PIN);
    spies.forEach((s) => s.mockRestore());
  });

  describe('per-user isolation', () => {
    async function twoUsers() {
      const s = setup();
      const a = (await s.call('userA', 'POST', '/api/accounts', newAccount)).json.account
        .id as string;
      await s.call('userA', 'PUT', '/api/prefs', DEFAULT_PREFS);
      return { ...s, a };
    }

    it("B can't list A's accounts or loans", async () => {
      const { call } = await twoUsers();
      const r = await call('userB', 'GET', '/api/loans');
      expect(r.json.accounts).toEqual([]);
      expect(r.json.loans).toEqual([]);
    });
    it("B can't edit, renew or delete A's account (404, not 403)", async () => {
      const { call, a, repo, creds } = await twoUsers();
      expect(
        (await call('userB', 'PATCH', `/api/accounts/${a}`, { displayName: 'x' })).status,
      ).toBe(404);
      expect((await call('userB', 'PATCH', `/api/accounts/${a}`, { pin: 'abc' })).status).toBe(404);
      expect(
        (await call('userB', 'POST', `/api/accounts/${a}/renew`, { checkoutIds: ['c1'] })).status,
      ).toBe(404);
      expect((await call('userB', 'DELETE', `/api/accounts/${a}`)).status).toBe(404);
      expect(await repo.listAccounts('userA')).toHaveLength(1);
      expect(creds.map.size).toBe(1);
    });
    it("a refresh only targets the caller's accounts", async () => {
      const { call, invoked } = await twoUsers();
      invoked.length = 0;
      await call('userB', 'POST', '/api/refresh');
      expect(invoked).toEqual([{ sub: 'userB' }]);
    });
    it("B's prefs and push subscriptions are separate", async () => {
      const { call, repo } = await twoUsers();
      expect((await call('userB', 'GET', '/api/prefs')).json.prefs).toBeNull();
      const sub = { endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } };
      await call('userA', 'POST', '/api/push-subscriptions', sub);
      await call('userB', 'DELETE', '/api/push-subscriptions', { endpoint: sub.endpoint });
      expect(await repo.listSubs('userA')).toHaveLength(1);
    });
    it('a scoped scrape never touches another user', async () => {
      const { repo, creds, a, call } = await twoUsers();
      await call('userB', 'POST', '/api/accounts', { ...newAccount, displayName: 'B' });
      const login = vi.spyOn(library, 'login');
      await runScrape({ repo, creds, library }, { sub: 'userB' });
      expect(login).toHaveBeenCalledTimes(1);
      expect((await repo.getAccount('userA', a))?.lastRefreshedAt).toBeDefined();
      login.mockRestore();
    });
  });

  describe('library selection', () => {
    const list: Library[] = [
      { id: 'palatinelibrary', name: 'Palatine Library District' },
      { id: 'aclibrary', name: 'Alameda County Library' },
    ];

    it('needs a library before a card can be added', async () => {
      const { call, repo } = setup({ noLibrary: true });
      const res = await call('u1', 'POST', '/api/accounts', newAccount);
      expect(res.status).toBe(400);
      expect(res.json.error).toMatch(/library/i);
      expect(await repo.listAccounts('u1')).toHaveLength(0);
    });

    it('treats an owner with cards but no recorded choice as Palatine', async () => {
      const raw = new MemoryRepo();
      await raw.putAccount('old', {
        id: 'a',
        displayName: 'x',
        maskedCard: '',
        fees: { total: 0, items: [] },
      });
      expect(await libraryFor(raw, 'old')).toBe('palatinelibrary');
      expect(await libraryFor(raw, 'new')).toBeUndefined();
    });

    it('loads the list on first use, then reads it from the cache', async () => {
      const fetchLibraryList = vi.fn(async (_excluded: string[]) => list);
      const { call } = setup({ noLibrary: true, fetchLibraryList });
      const first = await call('u1', 'GET', '/api/library');
      expect(first.json).toEqual({ selected: null, libraries: list, locked: false });
      await call('u1', 'GET', '/api/library');
      expect(fetchLibraryList).toHaveBeenCalledTimes(1);
    });

    it('falls back to Palatine only if the first load fails', async () => {
      const { call } = setup({
        noLibrary: true,
        fetchLibraryList: async () => {
          throw new Error('down');
        },
      });
      expect((await call('u1', 'GET', '/api/library')).json.libraries).toEqual([list[0]]);
    });

    it('signs in to the chosen library, and locks the choice while cards exist', async () => {
      const { call, repo } = setup({ noLibrary: true });
      await repo.putLibraryCatalog({ libraries: list, fetchedAt: 'now' });
      expect((await call('u1', 'PUT', '/api/library', { id: 'nope' })).status).toBe(400);
      expect((await call('u1', 'PUT', '/api/library', { id: 'Bad Host!' })).status).toBe(400);
      expect((await call('u1', 'PUT', '/api/library', { id: 'aclibrary' })).status).toBe(200);
      loginLibraries.length = 0;
      await call('u1', 'POST', '/api/accounts', newAccount);
      expect(loginLibraries).toEqual(['aclibrary']);
      const state = await call('u1', 'GET', '/api/library');
      expect(state.json).toMatchObject({ selected: list[1], locked: true });
      expect((await call('u1', 'PUT', '/api/library', { id: 'palatinelibrary' })).status).toBe(409);
      expect((await call('u1', 'PUT', '/api/library', { id: 'aclibrary' })).status).toBe(200);
    });

    describe('dead libraries', () => {
      const withDead = async () => {
        const probeLibrary = vi.fn(async (id: string): Promise<LibraryProbe> =>
          id === 'aclibrary' ? 'dead' : 'alive',
        );
        const s = setup({ noLibrary: true, probeLibrary });
        await s.repo.putLibraryCatalog({ libraries: list, fetchedAt: 'now' });
        return { ...s, probeLibrary };
      };

      it('rejects a dead library, excludes it, and removes it for everyone', async () => {
        const { call, repo } = await withDead();
        const res = await call('u1', 'PUT', '/api/library', { id: 'aclibrary' });
        expect(res.status).toBe(410);
        expect(await repo.getLibrary('u1')).toBeUndefined();
        expect(await repo.getExcludedLibraries()).toEqual(['aclibrary']);
        const other = await call('u2', 'GET', '/api/library');
        expect(other.json.libraries.map((l: Library) => l.id)).toEqual(['palatinelibrary']);
        // Gone from the list, so it can't be picked again.
        expect((await call('u2', 'PUT', '/api/library', { id: 'aclibrary' })).status).toBe(400);
      });

      it('keeps a library that is only unclear (blocked, timing out)', async () => {
        const s = setup({ noLibrary: true, probeLibrary: async () => 'unknown' });
        await s.repo.putLibraryCatalog({ libraries: list, fetchedAt: 'now' });
        expect((await s.call('u1', 'PUT', '/api/library', { id: 'aclibrary' })).status).toBe(200);
        expect(await s.repo.getExcludedLibraries()).toEqual([]);
        expect((await s.repo.getLibraryCatalog())?.libraries).toHaveLength(2);
      });

      it('checks only the library being picked, not the list, and not when unchanged', async () => {
        const probeLibrary = vi.fn(async (_id: string): Promise<LibraryProbe> => 'alive');
        const { call, repo } = setup({ noLibrary: true, probeLibrary });
        await repo.putLibraryCatalog({ libraries: list, fetchedAt: 'now' });
        await call('u1', 'GET', '/api/library');
        expect(probeLibrary).not.toHaveBeenCalled();
        await call('u1', 'PUT', '/api/library', { id: 'aclibrary' });
        expect(probeLibrary).toHaveBeenCalledTimes(1);
        expect(probeLibrary).toHaveBeenCalledWith('aclibrary');
        await call('u1', 'PUT', '/api/library', { id: 'aclibrary' });
        expect(probeLibrary).toHaveBeenCalledTimes(1);
      });

      it('leaves excluded libraries out of the first-load list', async () => {
        const fetchLibraryList = vi.fn(async (excluded: string[]) =>
          list.filter((l) => !excluded.includes(l.id)),
        );
        const { call, repo } = setup({ noLibrary: true, fetchLibraryList });
        await repo.addExcludedLibrary('aclibrary');
        const res = await call('u1', 'GET', '/api/library');
        expect(fetchLibraryList).toHaveBeenCalledWith(['aclibrary']);
        expect(res.json.libraries).toEqual([list[0]]);
      });
    });

    it("keeps one user's choice separate from another's", async () => {
      const { call, repo } = setup({ noLibrary: true });
      await repo.putLibraryCatalog({ libraries: list, fetchedAt: 'now' });
      await call('u1', 'PUT', '/api/library', { id: 'aclibrary' });
      expect((await call('u2', 'GET', '/api/library')).json.selected).toBeNull();
    });
  });

  it('renews, refreshes the cache and rejects ids that are not on the account', async () => {
    const { call, repo } = setup();
    const id = (await call('u1', 'POST', '/api/accounts', newAccount)).json.account.id;
    const ok = await call('u1', 'POST', `/api/accounts/${id}/renew`, { checkoutIds: ['c1'] });
    expect(ok.json.results[0]).toMatchObject({ ok: true, dueDate: '2026-12-15' });
    expect(
      (await call('u1', 'POST', `/api/accounts/${id}/renew`, { checkoutIds: ['nope'] })).status,
    ).toBe(404);
    expect(await repo.listLoans('u1')).toHaveLength(1);
  });

  it('updates the PIN only if it signs in, and deletes everything with the account', async () => {
    const { call, creds, repo } = setup();
    const id = (await call('u1', 'POST', '/api/accounts', newAccount)).json.account.id;
    expect((await call('u1', 'PATCH', `/api/accounts/${id}`, { pin: 'wrong' })).status).toBe(400);
    expect((await call('u1', 'PATCH', `/api/accounts/${id}`, { pin: 'new-pin' })).status).toBe(200);
    expect([...creds.map.values()][0]?.pin).toBe('new-pin');
    await call('u1', 'DELETE', `/api/accounts/${id}`);
    expect(creds.map.size).toBe(0);
    expect(await repo.listAccounts('u1')).toHaveLength(0);
    expect(await repo.listLoans('u1')).toHaveLength(0);
  });

  it('rate-limits manual refresh per user', async () => {
    const { call, tick, invoked } = setup();
    const first = await call('u1', 'POST', '/api/refresh');
    expect(first.status).toBe(202);
    expect(Date.parse(first.json.startedAt)).not.toBeNaN();
    expect((await call('u1', 'POST', '/api/refresh')).status).toBe(429);
    expect((await call('u2', 'POST', '/api/refresh')).status).toBe(202);
    tick(REFRESH_COOLDOWN_MS + 1);
    expect((await call('u1', 'POST', '/api/refresh')).status).toBe(202);
    expect(invoked).toHaveLength(3);
  });

  it('validates preferences', async () => {
    const { call } = setup();
    expect((await call('u1', 'PUT', '/api/prefs', { ...DEFAULT_PREFS, hour: 30 })).status).toBe(
      400,
    );
    expect(
      (await call('u1', 'PUT', '/api/prefs', { ...DEFAULT_PREFS, timeZone: 'Mars/Base' })).status,
    ).toBe(400);
    expect((await call('u1', 'PUT', '/api/prefs', DEFAULT_PREFS)).status).toBe(200);
  });

  it('records a failed refresh on that account without stopping the others', async () => {
    const s = setup();
    const a1 = (await s.call('u1', 'POST', '/api/accounts', newAccount)).json.account.id;
    const a2 = (await s.call('u1', 'POST', '/api/accounts', { ...newAccount, displayName: 'Two' }))
      .json.account.id;
    s.creds.map.delete([...s.creds.map.keys()][0]!);
    await runScrape({ repo: s.repo, creds: s.creds, library }, { sub: 'u1' });
    const accounts = await s.repo.listAccounts('u1');
    expect(accounts.filter((a) => a.lastError)).toHaveLength(1);
    expect(accounts.filter((a) => !a.lastError)).toHaveLength(1);
    // Both were tried, so a client waiting on the refresh knows it's finished.
    expect(accounts.every((a) => a.lastAttemptAt)).toBe(true);
    expect([a1, a2]).toHaveLength(2);
  });
});

describe('library catalog refresh', () => {
  const libs = [{ id: 'aclibrary', name: 'Alameda County Library' }];

  it('caches the list on the daily run, even with no cards', async () => {
    const repo = new MemoryRepo();
    const creds = new MemoryCredentialStore();
    await runScrape({ repo, creds, library, fetchCatalog: async () => libs }, {});
    expect((await repo.getLibraryCatalog())?.libraries).toEqual(libs);
  });

  it('keeps the old list, and still refreshes cards, when the fetch fails', async () => {
    const s = setup();
    await s.call('u1', 'POST', '/api/accounts', newAccount);
    await s.repo.putLibraryCatalog({ libraries: libs, fetchedAt: 'old' });
    const failing = async () => {
      throw new Error('down');
    };
    const out = await runScrape(
      { repo: s.repo, creds: s.creds, library, fetchCatalog: failing },
      {},
    );
    expect(out).toEqual({ refreshed: 1 });
    expect((await s.repo.getLibraryCatalog())?.fetchedAt).toBe('old');
  });

  it('rebuilds only the list when asked, and never for a single user refresh', async () => {
    const repo = new MemoryRepo();
    const creds = new MemoryCredentialStore();
    const fetchCatalog = vi.fn(async (_excluded: string[]) => libs);
    await runScrape({ repo, creds, library, fetchCatalog }, { sub: 'u1' });
    expect(fetchCatalog).not.toHaveBeenCalled();
    await runScrape({ repo, creds, library, fetchCatalog }, { catalogOnly: true });
    expect(fetchCatalog).toHaveBeenCalledTimes(1);
  });

  it('leaves excluded libraries out of the daily list', async () => {
    const repo = new MemoryRepo();
    await repo.addExcludedLibrary('dead');
    const fetchCatalog = vi.fn(async (_excluded: string[]) => libs);
    await runScrape({ repo, creds: new MemoryCredentialStore(), library, fetchCatalog }, {});
    expect(fetchCatalog).toHaveBeenCalledWith(['dead']);
  });
});

describe('bad credentials', () => {
  it('pauses an account after a bad-credentials sign-in until the PIN is updated', async () => {
    const s = setup();
    const id = (await s.call('u1', 'POST', '/api/accounts', newAccount)).json.account.id;
    const stored = [...s.creds.map.keys()][0]!;
    s.creds.map.set(stored, { username: '21234000011234', pin: 'wrong' });

    const login = vi.spyOn(library, 'login');
    await runScrape({ repo: s.repo, creds: s.creds, library }, { sub: 'u1' });
    expect((await s.repo.getAccount('u1', id))?.needsAttention).toBe(true);

    login.mockClear();
    await runScrape({ repo: s.repo, creds: s.creds, library, fetchCatalog: async () => [] }, {});
    expect(login).not.toHaveBeenCalled(); // skipped, so the card can't get locked

    expect((await s.call('u1', 'PATCH', `/api/accounts/${id}`, { pin: 'good-pin' })).status).toBe(
      200,
    );
    const acct = await s.repo.getAccount('u1', id);
    expect(acct?.needsAttention).toBeUndefined();
    await runScrape({ repo: s.repo, creds: s.creds, library, fetchCatalog: async () => [] }, {});
    expect(login).toHaveBeenCalled();
    login.mockRestore();
  });

  it('does not pause on a temporary library outage', async () => {
    const s = setup();
    const id = (await s.call('u1', 'POST', '/api/accounts', newAccount)).json.account.id;
    const down: LibraryClient = {
      login: async () => {
        throw new LoginError('down', 'unavailable');
      },
    };
    await runScrape({ repo: s.repo, creds: s.creds, library: down }, { sub: 'u1' });
    const acct = await s.repo.getAccount('u1', id);
    expect(acct?.lastError).toBeDefined();
    expect(acct?.needsAttention).toBeUndefined();
  });

  describe('admin', () => {
    const asAdmin = (s: ReturnType<typeof setup>, method: string, path: string, body?: unknown) =>
      s.call('admin-sub', method, path, body, 'admin@example.com');

    it('reports whether the caller is an admin, ignoring email case', async () => {
      const s = setup();
      expect((await asAdmin(s, 'GET', '/api/me')).json).toEqual({
        email: 'admin@example.com',
        isAdmin: true,
      });
      expect((await s.call('u1', 'GET', '/api/me')).json.isAdmin).toBe(false);
    });

    it('forbids every admin route for everyone else', async () => {
      const s = setup();
      const u = await asAdmin(s, 'POST', '/api/admin/users', { ...named, email: 'x@example.com' });
      const sub = u.json.user.sub as string;
      for (const [m, p] of [
        ['GET', '/api/admin/users'],
        ['POST', '/api/admin/users'],
        ['PATCH', `/api/admin/users/${sub}`],
        ['DELETE', `/api/admin/users/${sub}`],
        ['PUT', `/api/admin/users/${sub}/name`],
        ['POST', '/api/admin/libraries/aclibrary/check'],
      ] as const) {
        const body = { email: 'y@example.com', enabled: false, givenName: 'A', familyName: 'B' };
        expect((await s.call('u1', m, p, body)).status).toBe(403);
      }
      expect(s.users.users).toHaveLength(1);
      expect(s.users.users[0]!.enabled).toBe(true);
      expect(s.users.users[0]).toMatchObject({ givenName: 'Test', familyName: 'User' });
    });

    describe('library check', () => {
      const libs: Library[] = [
        { id: 'palatinelibrary', name: 'Palatine Library District' },
        { id: 'aclibrary', name: 'Alameda County Library' },
        { id: 'wcls', name: 'Whatcom County Library System' },
      ];
      const check = async (result: LibraryProbe) => {
        const probeLibrary = vi.fn(async (_id: string) => result);
        const s = setup({ noLibrary: true, probeLibrary });
        await s.repo.putLibraryCatalog({ libraries: libs, fetchedAt: 'now' });
        return { ...s, probeLibrary };
      };

      it('excludes a dead library and removes it from the list for everyone', async () => {
        const s = await check('dead');
        const res = await asAdmin(s, 'POST', '/api/admin/libraries/aclibrary/check');
        expect(res.json).toEqual({ status: 'dead' });
        expect(await s.repo.getExcludedLibraries()).toEqual(['aclibrary']);
        const other = await s.call('u1', 'GET', '/api/library');
        expect(other.json.libraries.map((l: Library) => l.id)).toEqual(['palatinelibrary', 'wcls']);
      });

      it.each(['alive', 'unknown'] as const)('changes nothing when the result is %s', async (r) => {
        const s = await check(r);
        const res = await asAdmin(s, 'POST', '/api/admin/libraries/aclibrary/check');
        expect(res.json).toEqual({ status: r });
        expect(await s.repo.getExcludedLibraries()).toEqual([]);
        expect((await s.repo.getLibraryCatalog())?.libraries).toHaveLength(3);
      });

      it("makes one probe request and never changes the admin's own library", async () => {
        const s = await check('alive');
        await asAdmin(s, 'POST', '/api/admin/libraries/wcls/check');
        expect(s.probeLibrary).toHaveBeenCalledTimes(1);
        expect(s.probeLibrary).toHaveBeenCalledWith('wcls');
        expect(await s.repo.getLibrary('admin-sub')).toBeUndefined();
      });

      it('404s a library that is not in the list, without probing', async () => {
        const s = await check('dead');
        expect((await asAdmin(s, 'POST', '/api/admin/libraries/nope/check')).status).toBe(404);
        expect((await asAdmin(s, 'POST', '/api/admin/libraries/Bad Host/check')).status).toBe(404);
        expect(s.probeLibrary).not.toHaveBeenCalled();
      });
    });

    it('invites, lists with card counts, disables and re-enables', async () => {
      const s = setup();
      const bad = await asAdmin(s, 'POST', '/api/admin/users', { ...named, email: 'nope' });
      expect(bad.status).toBe(400);
      const inv = await asAdmin(s, 'POST', '/api/admin/users', {
        ...named,
        email: ' Kid@Example.com ',
      });
      expect(inv.status).toBe(201);
      expect(inv.json.user.email).toBe('kid@example.com');
      expect(
        (await asAdmin(s, 'POST', '/api/admin/users', { ...named, email: 'kid@example.com' }))
          .status,
      ).toBe(409);
      const sub = inv.json.user.sub as string;
      await s.call(sub, 'POST', '/api/accounts', newAccount);

      const list = await asAdmin(s, 'GET', '/api/admin/users');
      expect(list.json.users).toMatchObject([{ email: 'kid@example.com', cardCount: 1 }]);

      expect(
        (await asAdmin(s, 'PATCH', `/api/admin/users/${sub}`, { enabled: false })).status,
      ).toBe(200);
      expect(s.users.users[0]!.enabled).toBe(false);
      await asAdmin(s, 'PATCH', `/api/admin/users/${sub}`, { enabled: true });
      expect(s.users.users[0]!.enabled).toBe(true);
    });

    it('requires a first and last name to invite', async () => {
      const s = setup();
      for (const body of [
        { email: 'kid@example.com' },
        { email: 'kid@example.com', givenName: 'Kid' },
        { email: 'kid@example.com', givenName: '  ', familyName: 'Lee' },
      ]) {
        expect((await asAdmin(s, 'POST', '/api/admin/users', body)).status).toBe(400);
      }
      expect(s.users.users).toHaveLength(0);
      const inv = await asAdmin(s, 'POST', '/api/admin/users', {
        email: 'kid@example.com',
        givenName: ' Kid ',
        familyName: 'Lee',
      });
      expect(inv.json.user).toMatchObject({ givenName: 'Kid', familyName: 'Lee' });
    });

    it('sets names on existing users, including the admin, and sorts by last name', async () => {
      const s = setup();
      s.users.users.push(
        { sub: 'admin-sub', email: 'admin@example.com', status: 'CONFIRMED', enabled: true },
        { sub: 'old', email: 'aaa@example.com', status: 'CONFIRMED', enabled: true },
      );
      await asAdmin(s, 'POST', '/api/admin/users', {
        email: 'z@example.com',
        givenName: 'Zed',
        familyName: 'Adams',
      });
      const put = (sub: string, body: unknown) =>
        asAdmin(s, 'PUT', `/api/admin/users/${sub}/name`, body);
      expect((await put('admin-sub', { givenName: 'Ann', familyName: 'Baker' })).status).toBe(200);
      expect((await put('old', { givenName: '', familyName: 'X' })).status).toBe(400);
      expect((await put('nobody', { givenName: 'A', familyName: 'B' })).status).toBe(404);
      const list = (await asAdmin(s, 'GET', '/api/admin/users')).json.users;
      expect(list.map((u: { email: string }) => u.email)).toEqual([
        'z@example.com',
        'admin@example.com',
        'aaa@example.com',
      ]);
      expect(list[1]).toMatchObject({ givenName: 'Ann', familyName: 'Baker', isSelf: true });
      expect(list[2].givenName).toBeUndefined();
    });

    it("deletes a user's data and credentials but nobody else's", async () => {
      const s = setup();
      const a = (await asAdmin(s, 'POST', '/api/admin/users', { ...named, email: 'a@example.com' }))
        .json.user.sub as string;
      const b = (await asAdmin(s, 'POST', '/api/admin/users', { ...named, email: 'b@example.com' }))
        .json.user.sub as string;
      for (const sub of [a, b]) {
        await s.call(sub, 'POST', '/api/accounts', newAccount);
        await s.call(sub, 'PUT', '/api/prefs', DEFAULT_PREFS);
      }
      expect((await asAdmin(s, 'DELETE', `/api/admin/users/${a}`)).status).toBe(200);
      expect(await s.repo.listAccounts(a)).toHaveLength(0);
      expect(await s.repo.listLoans(a)).toHaveLength(0);
      expect(await s.repo.getPrefs(a)).toBeUndefined();
      expect(await s.repo.listAccounts(b)).toHaveLength(1);
      expect(await s.repo.getPrefs(b)).toBeDefined();
      expect(s.creds.map.size).toBe(1);
      expect(s.users.users.map((u) => u.sub)).toEqual([b]);
    });

    describe('linked accounts', () => {
      async function linked() {
        const s = setup();
        const invite = async (email: string) =>
          (await asAdmin(s, 'POST', '/api/admin/users', { ...named, email })).json.user
            .sub as string;
        const a = await invite('a@example.com');
        const b = await invite('b@example.com');
        const cardA = (await s.call(a, 'POST', '/api/accounts', newAccount)).json.account
          .id as string;
        const link = () => asAdmin(s, 'POST', `/api/admin/users/${a}/link`, { partner: b });
        return { s, a, b, cardA, link, invite };
      }

      it('merges cards and shares them in both directions, keeping alerts separate', async () => {
        const { s, a, b, cardA, link } = await linked();
        const cardB = (
          await s.call(b, 'POST', '/api/accounts', { ...newAccount, displayName: 'B' })
        ).json.account.id as string;
        expect((await link()).status).toBe(200);
        for (const who of [a, b]) {
          const r = await s.call(who, 'GET', '/api/loans');
          expect(r.json.accounts.map((x: { id: string }) => x.id).sort()).toEqual(
            [cardA, cardB].sort(),
          );
        }
        // PINs moved with the cards, so the partner can renew a card they didn't add.
        const owner = (await s.repo.getLink(a))!.owner;
        expect(await s.repo.listAccounts(owner)).toHaveLength(2);
        expect(s.creds.map.size).toBe(2);
        expect(
          (await s.call(b, 'POST', `/api/accounts/${cardA}/renew`, { checkoutIds: ['c1'] })).status,
        ).toBe(200);

        await s.call(a, 'PUT', '/api/prefs', DEFAULT_PREFS);
        expect((await s.call(b, 'GET', '/api/prefs')).json.prefs).toBeNull();
        await s.call(b, 'POST', '/api/push-subscriptions', {
          endpoint: 'https://push.example/b',
          keys: { p256dh: 'p', auth: 'a' },
        });
        expect(await s.repo.listSubs(a)).toHaveLength(0);
      });

      it('lets either partner edit and delete shared cards, and shares the refresh cooldown', async () => {
        const { s, a, b, cardA, link } = await linked();
        await link();
        const owner = (await s.repo.getLink(a))!.owner;
        expect(
          (await s.call(b, 'PATCH', `/api/accounts/${cardA}`, { displayName: 'Shared' })).status,
        ).toBe(200);
        expect((await s.repo.getAccount(owner, cardA))?.displayName).toBe('Shared');
        expect((await s.call(a, 'POST', '/api/refresh')).status).toBe(202);
        expect((await s.call(b, 'POST', '/api/refresh')).status).toBe(429);
        expect(s.invoked).toEqual([{ sub: owner }]);
        expect((await s.call(b, 'DELETE', `/api/accounts/${cardA}`)).status).toBe(200);
        expect((await s.call(a, 'GET', '/api/loans')).json.accounts).toHaveLength(0);
      });

      it('lists the link and the shared card count', async () => {
        const { s, a, b, link } = await linked();
        await link();
        const list = (await asAdmin(s, 'GET', '/api/admin/users')).json.users;
        expect(list).toMatchObject([
          { email: 'a@example.com', cardCount: 1, linkedWith: { sub: b, email: 'b@example.com' } },
          { email: 'b@example.com', cardCount: 1, linkedWith: { sub: a, email: 'a@example.com' } },
        ]);
      });

      it('lets an admin link their own account, but not everyone else', async () => {
        const { s, b } = await linked();
        const own = await asAdmin(s, 'POST', '/api/admin/users/admin-sub/link', { partner: b });
        expect(own.status).toBe(200);
        expect(
          (await s.call(b, 'POST', '/api/admin/users/admin-sub/link', { partner: b })).status,
        ).toBe(403);
      });

      it('rejects self-links, double links and unknown unlinks', async () => {
        const { s, a, b, link, invite } = await linked();
        const c = await invite('c@example.com');
        expect(
          (await asAdmin(s, 'POST', `/api/admin/users/${a}/link`, { partner: a })).status,
        ).toBe(409);
        await link();
        expect(
          (await asAdmin(s, 'POST', `/api/admin/users/${c}/link`, { partner: b })).status,
        ).toBe(409);
        expect(
          (await asAdmin(s, 'DELETE', `/api/admin/users/${c}/link`, { keeper: c })).status,
        ).toBe(409);
        expect(
          (await asAdmin(s, 'DELETE', `/api/admin/users/${a}/link`, { keeper: c })).status,
        ).toBe(409);
      });

      it.each(['a', 'b'] as const)(
        'on unlink, the chosen keeper (%s) keeps the cards',
        async (k) => {
          const { s, a, b, link } = await linked();
          await link();
          const keeper = k === 'a' ? a : b;
          const other = k === 'a' ? b : a;
          const r = await asAdmin(s, 'DELETE', `/api/admin/users/${a}/link`, { keeper });
          expect(r.status).toBe(200);
          expect((await s.call(keeper, 'GET', '/api/loans')).json.accounts).toHaveLength(1);
          expect((await s.call(other, 'GET', '/api/loans')).json.accounts).toHaveLength(0);
          expect(await s.repo.getLink(a)).toBeUndefined();
          expect(await s.repo.getLink(b)).toBeUndefined();
          // The kept card still has working credentials.
          const card = (await s.repo.listAccounts(keeper))[0]!;
          expect(
            (
              await s.call(keeper, 'POST', `/api/accounts/${card.id}/renew`, {
                checkoutIds: ['c1'],
              })
            ).status,
          ).toBe(200);
        },
      );

      it('deleting the owner leaves the cards with the partner', async () => {
        const { s, a, b, link } = await linked();
        await link();
        const owner = (await s.repo.getLink(a))!.owner;
        const gone = owner;
        const stays = owner === a ? b : a;
        expect((await asAdmin(s, 'DELETE', `/api/admin/users/${gone}`)).status).toBe(200);
        expect(await s.repo.getLink(stays)).toBeUndefined();
        expect((await s.call(stays, 'GET', '/api/loans')).json.accounts).toHaveLength(1);
        expect(s.creds.map.size).toBe(1);
      });

      it("deleting the non-owner leaves the owner's cards and unlinks", async () => {
        const { s, a, b, link } = await linked();
        await link();
        const owner = (await s.repo.getLink(a))!.owner;
        const gone = owner === a ? b : a;
        await asAdmin(s, 'DELETE', `/api/admin/users/${gone}`);
        expect(await s.repo.getLink(owner)).toBeUndefined();
        expect((await s.call(owner, 'GET', '/api/loans')).json.accounts).toHaveLength(1);
      });
    });

    it("won't let an admin disable or delete themself", async () => {
      const s = setup();
      expect((await asAdmin(s, 'DELETE', '/api/admin/users/admin-sub')).status).toBe(400);
      expect(
        (await asAdmin(s, 'PATCH', '/api/admin/users/admin-sub', { enabled: false })).status,
      ).toBe(400);
    });
  });
});
