import { Icon } from './icons';
import s from './ui.module.css';

/**
 * A person's own words in a few lines — a note to a trade, a reason — in the field's form (`--r-ctl`, the edge that
 * lights on focus). Saved by the screen when the field is left, never on every key.
 */
export function NoteField({ value, onChange, onDone, placeholder, label, max, rows = 3 }: { value: string; onChange: (text: string) => void; onDone?: () => void; placeholder: string; label: string; max: number; rows?: number }) {
  return (
    <textarea className={s.note} value={value} maxLength={max} rows={rows} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.target.value)} onBlur={onDone} />
  );
}

/**
 * Several picks at once — labels on a trade: each a pressed or unpressed control, the pressed one quiet-lit (`--chosen`)
 * with a check, never amber.
 */
export function Picks<Id extends string>({ label, options, chosen, onToggle }: { label: string; options: readonly Readonly<{ id: Id; label: string }>[]; chosen: readonly Id[]; onToggle: (id: Id) => void }) {
  return (
    <div className={s.picks} role="group" aria-label={label}>
      {options.map((option) => {
        const on = chosen.includes(option.id);
        return (
          <button key={option.id} type="button" className={s.pick} aria-pressed={on} onClick={() => onToggle(option.id)}>
            {on ? <Icon name="check" size="s" /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
