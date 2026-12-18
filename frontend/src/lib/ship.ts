// Pure helpers for the Ship workspaces (Export center, Runtime): naming rules, secret
// names, .env templates, Dockerfile facts, the exact shell commands shown to the user,
// and the post-download hash check. No network, no secret values.

import type { CatalogTool, Spec } from '@/api/types';

// ── Hugging Face naming ──────────────────────────────────────────────

/** Problems with a Hugging Face namespace or Space name (huggingface_hub repo-id rules). */
export function hfNameProblems(value: string, what: 'namespace' | 'name'): string[] {
  const label = what === 'namespace' ? 'Namespace' : 'Space name';
  const v = value.trim();
  if (!v) return [`${label} is required.`];
  const problems: string[] = [];
  if (v.length > 96) problems.push(`${label} must be at most 96 characters.`);
  if (!/^[A-Za-z0-9_.-]+$/.test(v)) problems.push("Use only letters, digits, '-', '_' and '.'.");
  else if (!/^\w/.test(v) || !/\w$/.test(v)) problems.push('Start and end with a letter, digit or underscore.');
  if (v.includes('--') || v.includes('..')) problems.push("Do not use '--' or '..'.");
  if (what === 'name' && v.toLowerCase().endsWith('.git')) problems.push("Do not end with '.git'.");
  return problems;
}

/** Hugging Face licence identifiers offered for the Space front matter. */
export const HF_LICENSES = ['apache-2.0', 'mit', 'bsd-3-clause', 'gpl-3.0', 'agpl-3.0', 'cc-by-4.0', 'other'] as const;

// ── secrets and environment ──────────────────────────────────────────

/** Credential names the version's tools need, from the server's tool catalogue. */
export function requiredSecretNames(spec: Spec | null | undefined, catalog: CatalogTool[]): string[] {
  const names = new Set<string>();
  for (const tool of spec?.tools ?? []) {
    for (const name of catalog.find((c) => c.name === tool.template)?.credentials ?? []) names.add(name);
  }
  return [...names].sort();
}

export interface ManifestInfo {
  package: string | null;
  entrypoint: string | null;
  requiredEnv: string[];
  optionalEnv: string[];
  toolSecrets: string[];
  files: Record<string, string>;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** The facts the Ship pages use from a runnable project's agent.manifest.json. */
export function parseManifest(text: string | null | undefined): ManifestInfo | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    return {
      package: typeof data.package === 'string' ? data.package : null,
      entrypoint: typeof data.entrypoint === 'string' ? data.entrypoint : null,
      requiredEnv: strings(data.required_env),
      optionalEnv: strings(data.optional_env),
      toolSecrets: strings(data.tool_secrets),
      files: data.files && typeof data.files === 'object' ? (data.files as Record<string, string>) : {},
    };
  } catch {
    return null;
  }
}

export interface EnvGroup {
  heading: string;
  names: string[];
}

/** A .env template with names only. Values are never filled in. */
export function envTemplate(title: string, groups: EnvGroup[]): string {
  const lines = [`# .env template for ${title}.`, '# Names only: fill in the values on your machine and never commit this file.'];
  const seen = new Set<string>();
  for (const group of groups) {
    const names = group.names.filter((n) => !seen.has(n));
    if (!names.length) continue;
    lines.push('', `# ${group.heading}`);
    for (const name of names) {
      seen.add(name);
      lines.push(`${name}=`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export interface ValidationReport {
  valid: boolean;
  checks: Array<{ name: string; status: string }>;
  errors: string[];
  warnings: string[];
  note: string | null;
}

/** The generation-time checks recorded in a runnable project's validation-report.json. */
export function parseValidationReport(text: string | null | undefined): ValidationReport | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    const checks = Array.isArray(data.checks)
      ? data.checks
          .filter((c): c is { name: unknown; status: unknown } => Boolean(c) && typeof c === 'object')
          .map((c) => ({ name: String(c.name ?? ''), status: String(c.status ?? '') }))
      : [];
    return {
      valid: data.valid === true,
      checks,
      errors: strings(data.errors),
      warnings: strings(data.warnings),
      note: typeof data.note === 'string' ? data.note : null,
    };
  } catch {
    return null;
  }
}

// ── Dockerfile ───────────────────────────────────────────────────────

export interface DockerfileInfo {
  base: string | null;
  expose: number[];
  entrypoint: string[] | null;
  cmd: string[] | null;
  user: string | null;
  workdir: string | null;
}

function execForm(rest: string): string[] {
  const trimmed = rest.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      /* shell form below */
    }
  }
  return ['/bin/sh', '-c', trimmed];
}

/** Facts read from a Dockerfile (last instruction wins, as Docker applies them). */
export function parseDockerfile(text: string): DockerfileInfo {
  const info: DockerfileInfo = { base: null, expose: [], entrypoint: null, cmd: null, user: null, workdir: null };
  const joined = text.replace(/\\\r?\n/g, ' ');
  for (const raw of joined.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z]+)\s+(.*)$/.exec(raw);
    if (!m || raw.trim().startsWith('#')) continue;
    const [, instruction, rest] = m;
    switch (instruction.toUpperCase()) {
      case 'FROM':
        info.base = rest.trim().split(/\s+/)[0] ?? null;
        break;
      case 'EXPOSE':
        for (const part of rest.trim().split(/\s+/)) {
          const port = Number.parseInt(part, 10);
          if (port > 0 && port < 65536) info.expose.push(port);
        }
        break;
      case 'ENTRYPOINT':
        info.entrypoint = execForm(rest);
        break;
      case 'CMD':
        info.cmd = execForm(rest);
        break;
      case 'USER':
        info.user = rest.trim();
        break;
      case 'WORKDIR':
        info.workdir = rest.trim();
        break;
    }
  }
  return info;
}

/** The command the container runs by default (ENTRYPOINT followed by CMD). */
export function defaultCommand(info: DockerfileInfo): string | null {
  const parts = [...(info.entrypoint ?? []), ...(info.cmd ?? [])];
  return parts.length ? parts.map(shellQuote).join(' ') : null;
}

// ── commands ─────────────────────────────────────────────────────────

/** Quote a value for a POSIX shell when it needs it. */
export function shellQuote(value: string): string {
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function imageTag(root: string, version: number): string {
  return `${root}:v${version}`;
}

/** Build and run the downloaded build context with Docker (the commands the README documents). */
export function dockerCommands(opts: { archive: string; root: string; version: number; runnable: boolean }): string {
  const image = imageTag(opts.root, opts.version);
  const lines = [
    `unzip ${shellQuote(opts.archive)}`,
    `cd ${shellQuote(opts.root)}`,
    'cp .env.example .env            # then fill in the values',
    `docker build -t ${image} .`,
  ];
  if (opts.runnable) {
    lines.push(
      `docker run --rm --env-file .env ${image} info`,
      `docker run --rm --env-file .env -v "$PWD/knowledge:/data/knowledge" ${image} run "your request"`,
    );
  } else {
    lines.push(`docker run --rm --env-file .env ${image}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Tag and push a locally built image to a registry the user is logged in to. */
export function registryCommands(local: string, remote: string): string {
  const first = remote.split('/')[0] ?? '';
  // Docker treats the first part as a registry host only when it looks like one.
  const host = remote.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost') ? first : null;
  return `docker login${host ? ` ${shellQuote(host)}` : ''}\ndocker tag ${local} ${shellQuote(remote)}\ndocker push ${shellQuote(remote)}\n`;
}

/** Problems with an image reference typed by the user (registry/namespace/name:tag). */
export function imageRefProblems(ref: string): string[] {
  const v = ref.trim();
  if (!v) return ['Enter the image reference, for example ghcr.io/you/agent:v1.'];
  if (!/^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]+)?(\/[a-z0-9]+([._-][a-z0-9]+)*)+(:[\w][\w.-]{0,127})?$/.test(v)) {
    return ['Use registry/namespace/name[:tag] in lower case, for example ghcr.io/you/agent:v1.'];
  }
  return [];
}

export function curlExample(endpoint: string, key: string): string {
  return `curl -X POST ${endpoint} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"input": "your request"}'

# The reply is a run. Poll it until its status is succeeded or failed:
curl ${endpoint}/<run id> -H "Authorization: Bearer ${key}"
`;
}

/** Commands to put a Space bundle into a Space repository the user created. */
export function hfPushCommands(opts: { namespace: string; name: string; archive: string; root: string; version: number; hash: string }): string {
  const repo = `${opts.namespace}/${opts.name}`;
  return [
    `git clone https://huggingface.co/spaces/${repo}`,
    `cd ${shellQuote(opts.name)}`,
    `unzip ../${shellQuote(opts.archive)}`,
    `cp -R ${shellQuote(opts.root)}/. . && rm -rf ${shellQuote(opts.root)}`,
    'git add -A',
    `git commit -m ${shellQuote(`${opts.root} v${opts.version} (${opts.hash.slice(0, 19)})`)}`,
    'git push',
    '',
  ].join('\n');
}

// ── verification ─────────────────────────────────────────────────────

export interface HashCheck {
  state: 'match' | 'mismatch' | 'missing';
  expected: string;
  received: string | null;
}

/** Compare the X-Agent-Spec-Hash the server sent with the version's stored hash. */
export function checkSpecHash(expected: string, received: string | null): HashCheck {
  if (!received) return { state: 'missing', expected, received: null };
  return { state: received.trim() === expected ? 'match' : 'mismatch', expected, received: received.trim() };
}

/** SHA-256 of downloaded bytes, or null where Web Crypto is unavailable (insecure context). */
export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
