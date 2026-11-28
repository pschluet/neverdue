import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { CheckIcon, ChevronDownIcon } from './Icons';
import { opensAbove } from './popover';
import type { SelectOption } from './Select';

/** Long lists stay snappy by rendering only the first matches. */
const MAX_SHOWN = 50;

/**
 * A type-ahead search box with a list of matches, following the WAI-ARIA "editable combobox with
 * list autocomplete" pattern. Focus stays in the input; the highlighted option is tracked with
 * aria-activedescendant.
 */
export function Combobox({
  label,
  value,
  options,
  onChange,
  placeholder,
  hint,
  disabled = false,
}: {
  label: string;
  value: string | null;
  options: SelectOption<string>[];
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedLabel = options.find((o) => o.value === value)?.label ?? '';
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  // While open the input shows what the user typed; otherwise the selected label.
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const shown = matches.slice(0, MAX_SHOWN);

  const show = (typed?: string) => {
    if (disabled || open) return;
    setQuery(typed ?? '');
    setActive(
      Math.max(
        0,
        options.findIndex((o) => o.value === value),
      ),
    );
    setAbove(opensAbove(inputRef.current, Math.min(options.length, MAX_SHOWN)));
    setOpen(true);
  };
  const hide = () => {
    setOpen(false);
    setQuery('');
  };
  const pick = (i: number) => {
    const o = shown[i];
    if (o && o.value !== value) onChange(o.value);
    hide();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) hide();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useLayoutEffect(() => {
    if (open) document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        show();
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setActive((a) => Math.min(shown.length - 1, a + 1));
        return;
      case 'ArrowUp':
        e.preventDefault();
        setActive((a) => Math.max(0, a - 1));
        return;
      case 'Enter':
        e.preventDefault();
        pick(active);
        return;
      case 'Escape':
        e.preventDefault();
        hide();
        return;
      case 'Tab':
        hide();
        return;
    }
  };

  return (
    <div className="field" ref={rootRef}>
      <label htmlFor={`${id}-input`}>{label}</label>
      <div className="select">
        <input
          ref={inputRef}
          id={`${id}-input`}
          className="combobox-input"
          role="combobox"
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && shown.length ? optionId(active) : undefined}
          value={open ? query : selectedLabel}
          onFocus={() => show()}
          onClick={() => show()}
          onChange={(e) => {
            // Typing while the list is closed (e.g. after Escape) reopens it, keeping the text.
            if (!open) show(e.target.value);
            else setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ChevronDownIcon className="combobox-chevron" />
        {open && (
          <ul
            id={listId}
            className={above ? 'select-list above' : 'select-list'}
            role="listbox"
            aria-label={label}
            // Keep focus in the input while tapping an option.
            onMouseDown={(e) => e.preventDefault()}
          >
            {shown.map((o, i) => (
              <li
                key={o.value}
                id={optionId(i)}
                role="option"
                aria-selected={o.value === value}
                className={i === active ? 'select-option active' : 'select-option'}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span>{o.label}</span>
                {o.value === value && <CheckIcon className="select-check" />}
              </li>
            ))}
            {shown.length === 0 && <li className="select-empty muted">No libraries match</li>}
            {matches.length > shown.length && (
              <li className="select-empty muted">
                Keep typing to narrow {matches.length} matches…
              </li>
            )}
          </ul>
        )}
      </div>
      {hint && <span className="muted small-text select-hint">{hint}</span>}
    </div>
  );
}
