// Design tokens for Agent Generator.
//
// Every value is a CSS custom property defined in global.css, so the same inline style
// follows the active theme (light / dark), accent and density without re-rendering.
// The literal palettes live in global.css (`:root`, `[data-theme='dark']`); keep the two
// in step when adding a token.

const v = (name: string) => `var(--ag-${name})`;

export const tokens = {
  // Surfaces
  bg: v('bg'), // application background
  panel: v('panel'), // cards, panels, dialogs, inputs
  surface: v('surface'), // subtle fills, hover rows
  input: v('input'), // text field and composer background
  surface2: v('surface2'),
  border: v('border'),
  borderStrong: v('border-strong'),
  sidebar: v('sidebar'),

  // Ink
  ink: v('ink'),
  ink2: v('ink2'),
  ink3: v('ink3'),
  muted: v('muted'),
  faint: v('faint'),
  onAccent: v('on-accent'),

  // Accent
  accent: v('accent'),
  accentHi: v('accent-hi'),
  accentDim: v('accent-dim'),

  // Status: strong colour, soft background, readable foreground
  ok: v('ok'),
  okBg: v('ok-bg'),
  okFg: v('ok-fg'),
  warn: v('warn'),
  warnBg: v('warn-bg'),
  warnFg: v('warn-fg'),
  err: v('err'),
  errBg: v('err-bg'),
  errFg: v('err-fg'),

  // Console
  termBg: v('term-bg'),
  termInk: v('term-ink'),
  termDim: v('term-dim'),
  termOk: v('term-ok'),
  termAcc: v('term-acc'),
  termWarn: v('term-warn'),
  termErr: v('term-err'),

  // Shape and depth
  radiusSm: v('radius-sm'),
  radius: v('radius'),
  radiusLg: v('radius-lg'),
  radiusXl: v('radius-xl'),
  shadowSm: v('shadow-sm'),
  shadow: v('shadow'),
  shadowLg: v('shadow-lg'),

  // Density-dependent sizes
  controlH: v('control-h'),
  controlHSm: v('control-h-sm'),

  // Type
  sans: v('sans'),
  serif: v('serif'),
  mono: v('mono'),
} as const;

export type Tokens = typeof tokens;

// Accent swatches. `value` is the light-theme colour; dark theme derives a lighter tint
// (`dark`) so text and focus rings keep their contrast on dark surfaces.
export const ACCENTS = [
  { id: 'cobalt', label: 'Cobalt', value: '#3155e7', dim: '#2342c2', hi: '#edf1ff', dark: '#829bff' },
  { id: 'teal', label: 'Teal', value: '#0f7b76', dim: '#0a524f', hi: '#e0f5f3', dark: '#4fd1c5' },
  { id: 'magenta', label: 'Magenta', value: '#b0337f', dim: '#7a1f57', hi: '#fde8f3', dark: '#f17ab8' },
  { id: 'amber', label: 'Amber', value: '#a15c00', dim: '#6e3f00', hi: '#fff3dc', dark: '#f5b54a' },
  { id: 'graphite', label: 'Graphite', value: '#3b4352', dim: '#1f2530', hi: '#eceef2', dark: '#b9c1cf' },
] as const;

export type AccentId = (typeof ACCENTS)[number]['id'];
