import type { ReactNode } from 'react';

export type PillVariant = 'default' | 'accent' | 'ok' | 'warn' | 'err';

// Stage taxonomy — applied to anything that is not fully shipped so we are honest about scope.
export type StagePill = 'core' | 'beta' | 'coming-soon' | 'new' | 'plugin' | 'verified' | 'recommended';

const STAGE_VARIANT: Record<StagePill, PillVariant> = {
  core: 'default',
  beta: 'warn',
  'coming-soon': 'default',
  new: 'accent',
  plugin: 'accent',
  verified: 'ok',
  recommended: 'accent',
};

const STAGE_LABEL: Record<StagePill, string> = {
  core: 'core',
  beta: 'beta',
  'coming-soon': 'coming soon',
  new: 'new',
  plugin: 'plug‑in',
  verified: 'verified',
  recommended: 'recommended',
};

interface PillProps {
  variant?: PillVariant;
  mono?: boolean;
  title?: string;
  children: ReactNode;
}

export function Pill({ variant = 'default', mono = false, title, children }: PillProps) {
  return (
    <span title={title} className={`ag-pill ag-pill-${variant}${mono ? ' ag-pill-mono' : ''}`}>
      {children}
    </span>
  );
}

export function StagePillBadge({ stage }: { stage: StagePill }) {
  return <Pill variant={STAGE_VARIANT[stage]}>{STAGE_LABEL[stage]}</Pill>;
}
