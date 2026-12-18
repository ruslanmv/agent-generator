import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'solid' | 'primary' | 'ghost' | 'quiet' | 'danger';
type Size = 'sm' | 'md';

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: Variant;
  size?: Size;
  iconOnly?: boolean;
  children?: ReactNode;
}

export function Button({
  variant = 'solid',
  size = 'md',
  iconOnly = false,
  className,
  children,
  ...rest
}: ButtonProps) {
  const classes = ['ag-btn', `ag-btn-${variant}`];
  if (size === 'sm') classes.push('ag-btn-sm');
  if (iconOnly) classes.push('ag-btn-icon');
  if (className) classes.push(className);
  return (
    <button {...rest} type={rest.type ?? 'button'} className={classes.join(' ')}>
      {children}
    </button>
  );
}
