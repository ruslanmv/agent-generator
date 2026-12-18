// Form fields: a labelled wrapper, a textarea, a select and a segmented control.

import { type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { tokens } from '@/styles/tokens';

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <label htmlFor={htmlFor} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
        {label}
      </label>
      {children}
      {hint && !error && <div className="ag-small">{hint}</div>}
      {error && <div style={{ fontSize: 12, color: tokens.err }}>{error}</div>}
    </div>
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={className ? `ag-textarea ${className}` : 'ag-textarea'} />;
}

export function Select({ children, className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={className ? `ag-select ${className}` : 'ag-select'}>
      {children}
    </select>
  );
}

/** A small set of mutually exclusive options shown side by side. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { id: T; label: ReactNode; title?: string }[];
  label: string;
}) {
  return (
    <div className="ag-segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          title={option.title}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
