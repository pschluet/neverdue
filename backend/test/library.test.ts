import { describe, expect, it } from 'vitest';
import {
  fetchLibraryList,
  labelDuplicates,
  parseLibraryList,
  probeLibrary,
} from '../src/lib/library/catalog.js';
import { createLibraryClient } from '../src/lib/library/client.js';
import { LoginError } from '../src/lib/types.js';

const loginPage = `<html><head><meta name="csrf-token" content="tok123"></head><body>
<form class="loginForm" method="post" action="https://palatinelibrary.bibliocommons.com/user/login?destination=%2Fuser_dashboard&amp;x=1"></form></body></html>`;

const blob = JSON.stringify({
  entities: { accounts: { '777': { id: 777 } } },
  pad: 'x'.repeat(11000),
});
const outPage = `<html><script type="application/json">${blob}</script></html>`;

const checkoutsJson = {
  borrowing: { checkouts: { items: ['c1', 'c2'], pagination: { pages: 1 } } },
  entities: {
    checkouts: {
      c1: {
        checkoutId: 'c1',
        metadataId: 'm1',
        dueDate: '2026-12-01',
        status: 'OUT',
        timesRenewed: 1,
        fines: 0,
        actions: ['renew'],
      },
      c2: {
        checkoutId: 'c2',
        metadataId: 'm2',
        dueDate: '2026-11-01',
        status: 'OUT',
        timesRenewed: 2,
        fines: null,
        actions: [],
      },
    },
    bibs: {
      m1: {
        briefInfo: {
          title: 'Ember Rising',
          subtitle: 'A Novel',
          authors: ['A. Writer'],
          format: 'BK',
        },
      },
      m2: { briefInfo: { title: 'Ember’s End', authors: [], format: 'BK' } },
    },
  },
};

const finesJson = {
  borrowing: {
    fines: { results: ['f1'], pagination: { number: 0, totalPages: 1 } },
    summaries: { fines: { totalAccrued: 0, totalCredits: 0, totalFines: 4.99 } },
  },
  entities: {
    fines: {
      f1: {
        id: 'f1',
        status: 'UNPAID',
        amount: 4.99,
        description: 'Replacement Cost',
        bibTitle: 'Duckling',
      },
    },
  },
};

function fakeFetch(opts: { loginOk?: boolean; loginBody?: string; renew?: unknown } = {}) {
  const calls: { url: string; method: string; cookie: string | null; body?: string }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method,
      cookie: headers.get('cookie'),
      body: init?.body ? String(init.body) : undefined,
    });
    if (url.endsWith('/user/login') && method === 'GET') return new Response(loginPage);
    if (url.includes('/user/login?') && method === 'POST') {
      if (opts.loginOk === false)
        return new Response(opts.loginBody ?? 'The username or PIN is incorrect. Please try again');
      const h = new Headers({
        Location: 'https://palatinelibrary.bibliocommons.com/user_dashboard',
      });
      h.append('Set-Cookie', 'session_id=abc; Domain=.bibliocommons.com; Path=/; HttpOnly');
      return new Response(null, { status: 302, headers: h });
    }
    if (url.endsWith('/v2/checkedout/out')) {
      return new Response(headers.get('cookie')?.includes('session_id') ? outPage : loginPage);
    }
    if (!headers.get('cookie')?.includes('session_id')) return new Response('{}', { status: 401 });
    if (url.includes('/checkouts?locale') && method === 'PATCH') return Response.json(opts.renew);
    if (url.includes('/checkouts?')) return Response.json(checkoutsJson);
    if (url.includes('/fines?')) return Response.json(finesJson);
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

describe('library client', () => {
  it('logs in and reads checkouts and fees', async () => {
    const { f, calls } = fakeFetch();
    const session = await createLibraryClient(f).login(
      { username: 'u', pin: 'p' },
      'palatinelibrary',
    );
    const loans = await session.getCheckouts();
    expect(loans).toHaveLength(2);
    expect(loans.find((l) => l.checkoutId === 'c1')).toMatchObject({
      title: 'Ember Rising: A Novel',
      author: 'A. Writer',
      dueDate: '2026-12-01',
      renewable: true,
    });
    expect(loans.find((l) => l.checkoutId === 'c2')?.renewable).toBe(false);
    const fees = await session.getFees();
    expect(fees.total).toBe(4.99);
    expect(fees.items[0]).toMatchObject({ description: 'Replacement Cost', amount: 4.99 });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toContain('authenticity_token=tok123');
    expect(post.url).toContain('destination=%2Fuser_dashboard&x=1');
    expect(calls.find((c) => c.url.includes('/checkouts?accountId=777'))).toBeTruthy();
  });

  it('reports a wrong PIN as bad-credentials', async () => {
    const { f } = fakeFetch({ loginOk: false });
    await expect(
      createLibraryClient(f).login({ username: 'u', pin: 'bad' }, 'palatinelibrary'),
    ).rejects.toMatchObject({
      name: 'LoginError',
      kind: 'bad-credentials',
    });
  });

  it('reports other login failures as unavailable', async () => {
    const { f } = fakeFetch({ loginOk: false, loginBody: 'An error occurred' });
    const err = await createLibraryClient(f)
      .login({ username: 'u', pin: 'p' }, 'palatinelibrary')
      .catch((e) => e);
    expect(err).toBeInstanceOf(LoginError);
    expect(err.kind).toBe('unavailable');
  });

  it('handles renew success, failure and mixed batches via HTTP 200 bodies', async () => {
    const { f, calls } = fakeFetch({
      renew: {
        borrowing: { checkouts: { items: ['c1'] } },
        entities: { checkouts: { c1: { dueDate: '2026-12-15', timesRenewed: 3 } } },
        failures: [
          {
            id: 'c2',
            errorResponseDTO: {
              message: 'Item has exceeded renewal limit, not allowed to renew',
              classification: 'RenewFailed',
            },
          },
        ],
      },
    });
    const session = await createLibraryClient(f).login(
      { username: 'u', pin: 'p' },
      'palatinelibrary',
    );
    const results = await session.renew(['c1', 'c2', 'c3']);
    expect(results[0]).toEqual({
      checkoutId: 'c1',
      ok: true,
      dueDate: '2026-12-15',
      timesRenewed: 3,
    });
    expect(results[1]).toMatchObject({
      checkoutId: 'c2',
      ok: false,
      message: expect.stringContaining('renewal limit'),
    });
    expect(results[2]).toMatchObject({ checkoutId: 'c3', ok: false });
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(JSON.parse(patch.body!)).toEqual({
      accountId: 777,
      checkoutIds: ['c1', 'c2', 'c3'],
      renew: true,
    });
  });

  it('fails loudly when the response shape changes', async () => {
    const { f } = fakeFetch();
    const session = await createLibraryClient((async (u: string, i?: RequestInit) =>
      String(u).includes('/checkouts?')
        ? Response.json({ unexpected: true })
        : f(u, i)) as typeof fetch).login({ username: 'u', pin: 'p' }, 'palatinelibrary');
    await expect(session.getCheckouts()).rejects.toThrow();
  });
});

it("signs in and reads data on the chosen library's domains", async () => {
  const { f, calls } = fakeFetch();
  const session = await createLibraryClient(f).login({ username: 'u', pin: 'p' }, 'aclibrary');
  await session.getCheckouts();
  expect(calls[0]?.url).toBe('https://aclibrary.bibliocommons.com/user/login');
  expect(
    calls.some((c) => c.url.startsWith('https://aclibrary.bibliocommons.com/v2/checkedout')),
  ).toBe(true);
  expect(
    calls.some((c) =>
      c.url.startsWith('https://gateway.bibliocommons.com/v2/libraries/aclibrary/checkouts?'),
    ),
  ).toBe(true);
});

it('refuses a library id that is not a plain subdomain', async () => {
  const { f, calls } = fakeFetch();
  await expect(
    createLibraryClient(f).login({ username: 'u', pin: 'p' }, 'evil.com/x'),
  ).rejects.toMatchObject({ name: 'LoginError' });
  expect(calls).toHaveLength(0);
});

describe('library catalog', () => {
  const option = (id: string, name: string) => `<option value="${id}">${name}</option>`;
  const page = (extra: string[] = []) =>
    `<select id="library_select">${[
      option('palatinelibrary', 'Palatine Library District'),
      option('topeka', 'Topeka &amp; Shawnee County'),
      option('bad id', 'Nope'),
      option('Evil.com', 'Nope'),
      ...Array.from({ length: 120 }, (_, i) => option(`lib${i}`, `Library ${i}`)),
      ...extra,
    ].join('\n')}</select>`;

  it('parses options, decodes entities and drops ids that are not subdomains', () => {
    const list = parseLibraryList(page());
    expect(list).toContainEqual({ id: 'topeka', name: 'Topeka & Shawnee County' });
    expect(list.some((l) => l.id === 'bad id' || l.id === 'Evil.com')).toBe(false);
  });

  it('shows the subdomain only where names repeat', () => {
    expect(
      labelDuplicates([
        { id: 'a', name: 'Same' },
        { id: 'b', name: 'Same' },
        { id: 'c', name: 'Other' },
      ]),
    ).toEqual([
      { id: 'c', name: 'Other' },
      { id: 'a', name: 'Same (a)' },
      { id: 'b', name: 'Same (b)' },
    ]);
  });

  const listFetch = (html: string, status = 200) =>
    (async () => new Response(html, { status })) as unknown as typeof fetch;

  it('leaves out excluded libraries, but never Palatine', async () => {
    const list = await fetchLibraryList(listFetch(page()), ['lib1', 'lib2', 'palatinelibrary']);
    const ids = list.map((l) => l.id);
    expect(ids).not.toContain('lib1');
    expect(ids).not.toContain('lib2');
    expect(ids).toEqual(expect.arrayContaining(['lib0', 'lib3', 'palatinelibrary']));
  });

  it('adds Palatine if the page lacks it, and makes one request in total', async () => {
    let calls = 0;
    const html = page().replace(option('palatinelibrary', 'Palatine Library District'), '');
    const f = (async () => (calls++, new Response(html))) as unknown as typeof fetch;
    const list = await fetchLibraryList(f);
    expect(list.some((l) => l.id === 'palatinelibrary')).toBe(true);
    expect(calls).toBe(1);
  });

  it('refuses a failed or short page, so a bad fetch never replaces the cache', async () => {
    await expect(fetchLibraryList(listFetch('<select></select>'))).rejects.toThrow();
    await expect(fetchLibraryList(listFetch(page(), 503))).rejects.toThrow();
  });
});

describe('probeLibrary', () => {
  const status = (n: number) =>
    (async () => new Response('', { status: n })) as unknown as typeof fetch;

  it('calls a library dead only on 404 or 410', async () => {
    expect(await probeLibrary('x', status(404))).toBe('dead');
    expect(await probeLibrary('x', status(410))).toBe('dead');
  });

  it('calls a library alive on 401, and never dead on blocks, errors or timeouts', async () => {
    expect(await probeLibrary('x', status(401))).toBe('alive');
    for (const n of [200, 403, 429, 500, 503])
      expect(await probeLibrary('x', status(n))).toBe('unknown');
    const boom = (async () => {
      throw new Error('timeout');
    }) as unknown as typeof fetch;
    expect(await probeLibrary('x', boom)).toBe('unknown');
  });

  it('checks the chosen library on its own gateway id, and never Palatine', async () => {
    const urls: string[] = [];
    const f = (async (u: string) => (
      urls.push(u),
      new Response('', { status: 401 })
    )) as unknown as typeof fetch;
    await probeLibrary('aclibrary', f);
    expect(urls[0]).toContain('/v2/libraries/aclibrary/');
    await probeLibrary('palatinelibrary', f);
    expect(urls).toHaveLength(1);
  });
});
