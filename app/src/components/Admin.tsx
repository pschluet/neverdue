import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keys, useAdminUsers } from '../lib/queries';
import type { AdminUser, Api, PersonName } from '../types';
import { AdminLibraries } from './AdminLibraries';
import { Select } from './Select';

const statusPill = (u: AdminUser) => {
  if (!u.enabled) return <span className="pill off">Disabled</span>;
  if (u.status === 'FORCE_CHANGE_PASSWORD')
    return <span className="pill warn">Not signed in yet</span>;
  return <span className="pill">Active</span>;
};

type AdminTab = 'users' | 'libraries';
const ADMIN_TABS: { id: AdminTab; label: string }[] = [
  { id: 'users', label: 'Users' },
  { id: 'libraries', label: 'Libraries' },
];

export function Admin({ api }: { api: Api }) {
  const [tab, setTab] = useState<AdminTab>('users');
  return (
    <>
      <div className="admin-tabs" role="tablist" aria-label="Admin sections">
        {ADMIN_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`admin-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`admin-panel-${t.id}`}
            className={tab === t.id ? 'chip active' : 'chip'}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`}>
        {tab === 'users' ? <AdminUsers api={api} /> : <AdminLibraries api={api} />}
      </div>
    </>
  );
}

const joined = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '';

/** "First Last", or '' when no name has been set yet. */
const nameOf = (u: PersonName) => [u.givenName, u.familyName].filter(Boolean).join(' ');
/** The name when set, otherwise the email: for prompts and pickers. */
const label = (u: PersonName & { email: string }) => nameOf(u) || u.email;
const initials = (u: PersonName) =>
  ((u.givenName?.[0] ?? '') + (u.familyName?.[0] ?? '')).toUpperCase() || '?';

type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

function AdminUsers({ api }: { api: Api }) {
  const queryClient = useQueryClient();
  const query = useAdminUsers(api);
  const users = query.data ?? null;
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? query.error?.message ?? null;

  const run: Run = async (fn) => {
    setError(null);
    try {
      await fn();
      // Linking and unlinking move cards between users, so loans change too.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.adminUsers }),
        queryClient.invalidateQueries({ queryKey: keys.loans }),
      ]);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  return (
    <section>
      <h2>Users</h2>
      <p className="muted small-text">
        Invited people sign in with an emailed code. Deleting a user also removes their library
        cards and stored PINs. Linked users share the same cards and checkouts but keep their own
        alert settings.
      </p>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      <Invite api={api} run={run} />
      {users === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <ul className="list">
          {users.map((u) => (
            <UserRow key={u.sub} user={u} users={users} api={api} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

function UserRow({
  user: u,
  users,
  api,
  run,
}: {
  user: AdminUser;
  users: AdminUser[];
  api: Api;
  run: Run;
}) {
  const [mode, setMode] = useState<'view' | 'name' | 'link'>('view');
  const name = nameOf(u);

  return (
    <li className="glass card user-card" data-testid="user">
      <div className="user-head">
        <span className={name ? 'avatar' : 'avatar empty'} aria-hidden="true">
          {initials(u)}
        </span>
        <div className="user-main">
          <div className="user-title">
            {name ? (
              <strong className="user-name">{name}</strong>
            ) : (
              <span className="user-name muted">No name yet</span>
            )}
            {u.isSelf && <span className="muted you"> (you)</span>}
          </div>
          <strong className="user-email">{u.email}</strong>
          <div className="meta">
            {statusPill(u)}
            {u.linkedWith && (
              <span className="pill" data-testid="linked">
                Linked with {label(u.linkedWith)}
              </span>
            )}
            <span className="muted">
              {u.cardCount} {u.cardCount === 1 ? 'card' : 'cards'}
              {u.createdAt && ` · joined ${joined(u.createdAt)}`}
            </span>
          </div>
        </div>
      </div>
      {mode === 'name' ? (
        <NameForm
          user={u}
          onCancel={() => setMode('view')}
          onSubmit={async (given, family) => {
            if (await run(() => api.adminSetUserName(u.sub, given, family))) setMode('view');
          }}
        />
      ) : mode === 'link' ? (
        u.linkedWith ? (
          <Unlink
            user={u}
            onCancel={() => setMode('view')}
            onSubmit={async (keeper) => {
              if (await run(() => api.adminUnlinkUser(u.sub, keeper))) setMode('view');
            }}
          />
        ) : (
          <LinkForm
            user={u}
            candidates={users.filter((o) => o.sub !== u.sub && !o.linkedWith)}
            onCancel={() => setMode('view')}
            onSubmit={async (partner) => {
              if (await run(() => api.adminLinkUsers(u.sub, partner))) setMode('view');
            }}
          />
        )
      ) : (
        <div className="user-actions">
          <button
            className={name ? 'btn small' : 'btn small primary'}
            onClick={() => setMode('name')}
          >
            {name ? 'Edit name' : 'Add name'}
          </button>
          <button className="btn small" onClick={() => setMode('link')}>
            {u.linkedWith ? 'Unlink…' : 'Link…'}
          </button>
          {!u.isSelf && (
            <>
              <button
                className="btn small"
                onClick={() => void run(() => api.adminSetUserEnabled(u.sub, !u.enabled))}
              >
                {u.enabled ? 'Disable' : 'Enable'}
              </button>
              <button
                className="btn small danger"
                onClick={() => {
                  const keep = u.linkedWith ? ` Their cards stay with ${label(u.linkedWith)}.` : '';
                  if (window.confirm(`Delete ${label(u)} and all their data?${keep}`))
                    void run(() => api.adminDeleteUser(u.sub));
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function NameFields({
  given,
  family,
  setGiven,
  setFamily,
}: {
  given: string;
  family: string;
  setGiven: (v: string) => void;
  setFamily: (v: string) => void;
}) {
  return (
    <div className="name-row">
      <label>
        First name
        <input
          required
          maxLength={60}
          autoComplete="off"
          value={given}
          onChange={(e) => setGiven(e.target.value)}
        />
      </label>
      <label>
        Last name
        <input
          required
          maxLength={60}
          autoComplete="off"
          value={family}
          onChange={(e) => setFamily(e.target.value)}
        />
      </label>
    </div>
  );
}

function NameForm({
  user,
  onCancel,
  onSubmit,
}: {
  user: AdminUser;
  onCancel: () => void;
  onSubmit: (given: string, family: string) => Promise<void>;
}) {
  const [given, setGiven] = useState(user.givenName ?? '');
  const [family, setFamily] = useState(user.familyName ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack user-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onSubmit(given.trim(), family.trim());
        setBusy(false);
      }}
    >
      <NameFields given={given} family={family} setGiven={setGiven} setFamily={setFamily} />
      <div className="user-actions">
        <button className="btn small primary" disabled={busy || !given.trim() || !family.trim()}>
          Save
        </button>
        <button type="button" className="btn small ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Invite({ api, run }: { api: Api; run: Run }) {
  const empty = { givenName: '', familyName: '', email: '' };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="glass card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const input = {
          email: form.email,
          givenName: form.givenName.trim(),
          familyName: form.familyName.trim(),
        };
        if (await run(() => api.adminInviteUser(input))) setForm(empty);
        setBusy(false);
      }}
    >
      <h3>Invite a user</h3>
      <NameFields
        given={form.givenName}
        family={form.familyName}
        setGiven={(givenName) => setForm({ ...form, givenName })}
        setFamily={(familyName) => setForm({ ...form, familyName })}
      />
      <label>
        Email
        <input
          required
          type="email"
          autoComplete="off"
          autoCapitalize="none"
          placeholder="friend@example.com"
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
        />
      </label>
      <button
        className="btn primary"
        disabled={busy || !form.givenName.trim() || !form.familyName.trim()}
      >
        {busy ? 'Inviting…' : 'Invite'}
      </button>
    </form>
  );
}

function LinkForm({
  user,
  candidates,
  onCancel,
  onSubmit,
}: {
  user: AdminUser;
  candidates: AdminUser[];
  onCancel: () => void;
  onSubmit: (partner: string) => Promise<void>;
}) {
  const [partner, setPartner] = useState(candidates[0]?.sub ?? '');
  if (candidates.length === 0) {
    return (
      <div className="stack user-edit">
        <p className="muted small-text">No other unlinked users to link {label(user)} to.</p>
        <button className="btn small" onClick={onCancel}>
          Close
        </button>
      </div>
    );
  }
  return (
    <form
      className="stack user-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(partner);
      }}
    >
      <Select
        label={`Link ${label(user)} with`}
        value={partner}
        onChange={setPartner}
        options={candidates.map((c) => ({
          value: c.sub,
          label: nameOf(c) ? `${nameOf(c)} (${c.email})` : c.email,
        }))}
      />
      <p className="muted small-text">
        Both users will see all of both users&apos; cards and checkouts. Each keeps their own alert
        settings.
      </p>
      <div className="row gap">
        <button className="btn primary small">Link</button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Unlink({
  user,
  onCancel,
  onSubmit,
}: {
  user: AdminUser;
  onCancel: () => void;
  onSubmit: (keeper: string) => Promise<void>;
}) {
  const partner = user.linkedWith!;
  const [keeper, setKeeper] = useState(user.sub);
  return (
    <form
      className="stack user-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(keeper);
      }}
    >
      <fieldset className="stack">
        <legend>Who keeps the cards?</legend>
        {[
          { sub: user.sub, text: label(user) },
          { sub: partner.sub, text: label(partner) },
        ].map((o) => (
          <label key={o.sub} className="radio-row">
            <input
              type="radio"
              name={`keeper-${user.sub}`}
              checked={keeper === o.sub}
              onChange={() => setKeeper(o.sub)}
            />
            {o.text}
          </label>
        ))}
      </fieldset>
      <p className="muted small-text">The other user will start with no cards.</p>
      <div className="row gap">
        <button className="btn primary small">Unlink</button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
