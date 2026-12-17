// Form fields: a labelled wrapper, a textarea and a select, styled like the Input primitive.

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={htmlFor} style={{ fontSize: 13, fontWeight: 500, color: tokens.ink2 }}>
        {label}
      </label>
      {children}
      {hint && !error && <div className="ag-small">{hint}</div>}
      {error && <div style={{ fontSize: 12, color: tokens.err }}>{error}</div>}
    </div>
  );
}

const boxStyle = {
  border: `1px solid ${tokens.border}`,
  background: '#fff',
  color: tokens.ink,
  outline: 'none',
  borderRadius: 0,
  width: '100%',
} as const;

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      style={{
        ...boxStyle,
        padding: '10px 12px',
        font: `14px/1.5 ${tokens.sans}`,
        resize: 'vertical',
        minHeight: 80,
        ...props.style,
      }}
      onFocus={(e) => {
        e.currentTarget.style.borderColor = tokens.ink;
        props.onFocus?.(e);
      }}
      onBlur={(e) => {
        e.currentTarget.style.borderColor = tokens.border;
        props.onBlur?.(e);
      }}
    />
  );
}

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      style={{
        ...boxStyle,
        height: 36,
        padding: '0 10px',
        font: `14px/1 ${tokens.sans}`,
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        ...props.style,
      }}
    >
      {children}
    </select>
  );
}
