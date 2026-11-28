import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { keys, useLibrary } from '../lib/queries';
import type { Api, Library, LibraryCheck } from '../types';
import { Combobox } from './Combobox';

const RESULT: Record<LibraryCheck, { pill: string; className: string; text: string }> = {
  alive: {
    pill: 'Available',
    className: 'pill',
    text: 'The library answered, so it stays in the list.',
  },
  dead: {
    pill: 'Not available',
    className: 'pill warn',
    text: 'The library no longer exists, so it was removed from the list for everyone.',
  },
  unknown: {
    pill: 'Couldn’t verify',
    className: 'pill off',
    text: 'The library’s site didn’t answer clearly, so it was left in the list.',
  },
};

/** Lets an admin browse the available libraries and check one; a dead one is removed for everyone. */
export function AdminLibraries({ api }: { api: Api }) {
  const queryClient = useQueryClient();
  const library = useLibrary(api);
  const libraries = library.data?.libraries ?? null;
  const [checked, setChecked] = useState<{ library: Library; status: LibraryCheck } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async (id: string) => {
    const picked = libraries?.find((l) => l.id === id);
    if (!picked) return;
    setBusy(true);
    setError(null);
    setChecked(null);
    try {
      const { status } = await api.adminCheckLibrary(id);
      setChecked({ library: picked, status });
      // A dead library is gone from the list, so reload it.
      if (status === 'dead') await queryClient.invalidateQueries({ queryKey: keys.library });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = error ?? library.error?.message ?? null;
  const result = checked && RESULT[checked.status];

  return (
    <section>
      <h2>Libraries</h2>
      {libraries && (
        <p className="muted small-text">
          {libraries.length} {libraries.length === 1 ? 'library' : 'libraries'} available
        </p>
      )}
      {shown && (
        <div className="banner error" role="alert">
          {shown}
        </div>
      )}
      {libraries === null ? (
        !shown && <p className="muted">Loading…</p>
      ) : (
        <div className="glass card stack library-picker">
          <Combobox
            label="Search libraries"
            placeholder="Search for a library"
            // After a dead result the library is no longer in the list, so nothing is selected.
            value={checked?.status === 'dead' ? null : (checked?.library.id ?? null)}
            options={libraries.map((l) => ({ value: l.id, label: l.name }))}
            disabled={busy}
            onChange={(id) => void check(id)}
          />
        </div>
      )}
      {busy && <p className="muted small-text">Checking…</p>}
      {checked && result && (
        <div className="glass card stack" data-testid="library-result">
          <div className="row gap between">
            <strong>{checked.library.name}</strong>
            <span className={result.className}>{result.pill}</span>
          </div>
          <p className="muted small-text">{result.text}</p>
        </div>
      )}
    </section>
  );
}
