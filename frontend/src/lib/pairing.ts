// OllaBridge device pairing: code normalisation and the state of a pairing.
//
// A pairing code may be typed as shown ("ABCD-1234"), compact ("ABCD1234") or with spaces;
// it is sent compact. Case is kept as typed. A pairing's state comes from the server: its
// connection and the result of its last test — never assumed.

import type { Connection } from '@/api/types';

/** Default OllaBridge Cloud address, used when the operator has not configured one. */
export const OLLABRIDGE_CLOUD_URL = 'https://app.ollabridge.com';

export function normalizePairingCode(input: string): string {
  return input.replace(/[\s-]+/g, '');
}

/** Why a code cannot be sent yet, or null when it looks valid (the server decides). */
export function pairingCodeProblem(input: string): string | null {
  const code = normalizePairingCode(input);
  if (!code) return 'Enter the pairing code shown in OllaBridge.';
  if (!/^[A-Za-z0-9]+$/.test(code)) return 'A pairing code has only letters and digits (hyphens and spaces are ignored).';
  if (code.length < 4 || code.length > 16) return 'A pairing code has 4 to 16 letters and digits.';
  return null;
}

const LOCALHOST_HOST = /^(\s*https?:\/\/)localhost(?=[:/]|\s*$)/i;

/**
 * True when a gateway address names `localhost`. On Windows, `localhost` is tried over IPv6
 * first; a gateway inside WSL does not answer there, so every request can wait about 20 s
 * before it falls back to IPv4. `127.0.0.1` reaches the same gateway at once.
 */
export function namesLocalhost(url: string): boolean {
  return LOCALHOST_HOST.test(url);
}

/** The same address with `localhost` replaced by `127.0.0.1`. */
export function withLoopbackAddress(url: string): string {
  return url.replace(LOCALHOST_HOST, '$1127.0.0.1');
}

export type PairingState = 'untested' | 'working' | 'expired' | 'error';

/**
 * State of a saved pairing from its last diagnostics: `expired` when OllaBridge no longer
 * accepts the token (rejected authentication), `error` for any other failure.
 */
export function pairingState(connection: Pick<Connection, 'last_test'>): PairingState {
  const test = connection.last_test;
  if (!test) return 'untested';
  if (test.ok) return 'working';
  const auth = test.checks.find((check) => check.id === 'authentication');
  return auth?.status === 'fail' ? 'expired' : 'error';
}
