import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';

/**
 * An editable word in THE rule sentence: an auto-width inline pill (it is the word itself, so the sentence keeps its
 * rhythm) that opens a small popover: a list of choices, or a one-line input. Keyboard: Enter/Space/ArrowDown open;
 * ArrowUp/ArrowDown/Home/End move; Enter picks or saves; Escape closes and returns focus to the pill.
 * All styling is bundled CSS on ADS tokens (no runtime-injected styles: Forge CSP style-src 'self').
 */

export type Choice = { label: string; value: string; hint?: string };

type Common = {
  /** What the word is, for screen readers ("Field for condition 1"). */
  label: string;
  /** The word as it reads in the sentence. */
  text: string;
  numeric?: boolean;
  /** The approval count: body font with tabular figures, not font.code (UI gate 2 J-m16). */
  count?: boolean;
  invalid?: boolean;
  disabled?: boolean;
};
type MenuProps = Common & { kind: 'menu'; choices: Choice[]; value: string; onPick: (value: string) => void };
type InputProps = Common & {
  kind: 'input';
  /** The input's starting text (the raw value, e.g. "500"). */
  value: string;
  hint?: string;
  inputMode?: 'numeric' | 'decimal' | 'text';
  /** Returns an error to show, or null when saved. */
  onCommit: (raw: string) => string | null;
};

const FILTER_AT = 8;

export function TokenEditor(props: MenuProps | InputProps) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const wrap = useRef<HTMLSpanElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const popId = useId();

  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };

  // Close on a click outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Keep the popover inside the frame: open leftwards when it would cross the right edge (390px screens).
  useLayoutEffect(() => {
    if (!open || !wrap.current) return;
    const r = wrap.current.getBoundingClientRect();
    setAlignRight(r.left + 280 > (document.documentElement.clientWidth || window.innerWidth));
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setOpen(true);
    }
  };

  return (
    <span ref={wrap} className={`rb-tok${open ? ' is-open' : ''}`}>
      <button
        ref={button}
        type="button"
        className={`rb-tok-pill${props.count ? ' rb-tok-pill--count' : props.numeric ? ' rb-tok-pill--num' : ''}${props.invalid ? ' is-invalid' : ''}`}
        aria-haspopup={props.kind === 'menu' ? 'listbox' : 'dialog'}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-invalid={props.invalid || undefined}
        disabled={props.disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
      >
        <span className="rb-visually-hidden">{props.label}: </span>
        <span className="rb-tok-text">{props.text}</span>
        <span className="rb-tok-chev" aria-hidden="true">
          <ChevronDownIcon label="" size="small" color="currentColor" />
        </span>
      </button>
      {open &&
        (props.kind === 'menu' ? (
          <Menu id={popId} {...props} alignRight={alignRight} onClose={close} />
        ) : (
          <InputPop id={popId} {...props} alignRight={alignRight} onClose={close} />
        ))}
    </span>
  );
}

function Menu({ id, label, choices, value, onPick, onClose, alignRight }: MenuProps & { id: string; alignRight: boolean; onClose: (focus?: boolean) => void }) {
  const [filter, setFilter] = useState('');
  const shown = filter ? choices.filter((c) => c.label.toLowerCase().includes(filter.toLowerCase())) : choices;
  const [active, setActive] = useState(() => Math.max(0, choices.findIndex((c) => c.value === value)));
  const list = useRef<HTMLUListElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const withFilter = choices.length > FILTER_AT;

  useEffect(() => {
    (withFilter ? filterRef.current : list.current)?.focus();
  }, [withFilter]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (c: Choice | undefined) => {
    if (!c) return;
    onClose(true);
    if (c.value !== value) onPick(c.value);
  };
  const onKey = (e: KeyboardEvent) => {
    const last = shown.length - 1;
    if (e.key === 'ArrowDown') setActive((a) => Math.min(last, a + 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'Enter') pick(shown[active]);
    else if (e.key === 'Escape') onClose(true);
    else if (e.key === 'Tab') onClose(false);
    else return;
    e.preventDefault();
  };

  return (
    <div className={`rb-pop${alignRight ? ' rb-pop--right' : ''}`} onKeyDown={onKey}>
      {withFilter && (
        <input
          ref={filterRef}
          className="rb-pop-input"
          type="text"
          placeholder="Type to filter"
          aria-label={`Filter ${label.toLowerCase()} choices`}
          aria-controls={id}
          aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setActive(0);
          }}
        />
      )}
      <ul
        ref={list}
        id={id}
        role="listbox"
        aria-label={label}
        tabIndex={withFilter ? -1 : 0}
        aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
        className="rb-pop-list"
      >
        {shown.length === 0 && <li className="rb-pop-empty">No match</li>}
        {shown.map((c, i) => (
          <li
            key={c.value}
            id={`${id}-${i}`}
            data-index={i}
            role="option"
            aria-selected={c.value === value}
            className={`rb-pop-option${i === active ? ' is-active' : ''}`}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(c)}
          >
            <span>{c.label}</span>
            {c.hint && <span className="rb-pop-hint">{c.hint}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function InputPop({ id, label, value, hint, inputMode, onCommit, onClose, alignRight }: InputProps & { id: string; alignRight: boolean; onClose: (focus?: boolean) => void }) {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const save = () => {
    if (text.trim() === value.trim()) return onClose(true);
    const err = onCommit(text);
    if (err) setError(err);
    else onClose(true);
  };
  return (
    <div className={`rb-pop rb-pop--input${alignRight ? ' rb-pop--right' : ''}`} role="dialog" aria-label={label} id={id}>
      <input
        ref={input}
        className={`rb-pop-input${error ? ' is-invalid' : ''}`}
        type="text"
        inputMode={inputMode}
        aria-label={label}
        aria-invalid={!!error || undefined}
        aria-describedby={`${id}-help`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose(true);
          }
        }}
      />
      <p id={`${id}-help`} className={error ? 'rb-pop-error' : 'rb-pop-hint'} role={error ? 'alert' : undefined}>
        {error ?? hint ?? 'Enter to save, Esc to cancel.'}
      </p>
    </div>
  );
}
