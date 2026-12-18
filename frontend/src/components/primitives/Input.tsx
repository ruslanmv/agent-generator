import type { InputHTMLAttributes } from 'react';
import { Icon } from '@/components/icons/Icon';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={className ? `ag-input ${className}` : 'ag-input'} />;
}

interface CheckboxProps {
  checked: boolean;
  onChange?: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  id?: string;
}

/** An accessible checkbox. Give it `label` when no visible <label> names it. */
export function Checkbox({ checked, onChange, disabled, label, id }: CheckboxProps) {
  return (
    <button
      type="button"
      id={id}
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="ag-check"
      onClick={() => onChange?.(!checked)}
    >
      {checked && <Icon name="check" size={11} stroke="currentColor" style={{ strokeWidth: 2.4 }} />}
    </button>
  );
}
