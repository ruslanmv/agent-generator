// The specification exactly as the server will store it, and its content hash.
//
// The engine stores `canonical_json(spec.model_dump(mode="json"))` and identifies a version
// by `sha256:<hex>` of that text (agent_generator.application.runtime_project.spec_hash).
// Reproducing it here lets the editor show the hash of the draft being reviewed and check,
// after saving, that the server stored exactly that content. The server stays authoritative:
// a mismatch is reported, never hidden.
//
// Keep `normalizeSpec` in step with agent_generator/domain/project_spec.py (field order does
// not matter — keys are sorted — but every field and default does).

import type { Spec } from '@/api/types';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Loose = Record<string, unknown>;

const obj = (value: unknown): Loose => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Loose) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const or = <T,>(value: unknown, fallback: T): T => (value === undefined ? fallback : (value as T));
const strings = (value: unknown): string[] => list(value).map((v) => v as string);
const stringMap = (value: unknown): Record<string, string> => ({ ...(obj(value) as Record<string, string>) });

/** Every field of the spec, with the engine's defaults filled in and unknown keys dropped. */
export function normalizeSpec(spec: Spec): Spec {
  const s = spec as unknown as Loose;
  const llm = obj(s.llm);
  const runtime = obj(s.runtime);
  const knowledge = obj(s.knowledge);
  const memory = obj(s.memory);
  const permissions = obj(s.permissions);
  const limits = obj(s.limits);
  const normalized = {
    name: s.name,
    version: or(s.version, '1.0'),
    template_tier: or(s.template_tier, 'production'),
    metadata: stringMap(s.metadata),
    description: s.description,
    framework: s.framework,
    artifact_mode: or(s.artifact_mode, 'code_only'),
    llm: {
      provider: or(llm.provider, 'watsonx'),
      model: or(llm.model, 'meta-llama/llama-3-3-70b-instruct'),
      temperature: or(llm.temperature, 0),
      max_tokens: or(llm.max_tokens, 1024),
    },
    agents: list(s.agents).map((raw) => {
      const a = obj(raw);
      return {
        id: a.id,
        role: a.role,
        goal: a.goal,
        backstory: or(a.backstory, ''),
        tools: strings(a.tools),
        llm_override: or(a.llm_override, null),
      };
    }),
    tasks: list(s.tasks).map((raw) => {
      const t = obj(raw);
      return {
        id: t.id,
        description: t.description,
        agent_id: t.agent_id,
        expected_output: t.expected_output,
        depends_on: strings(t.depends_on),
      };
    }),
    tools: list(s.tools).map((raw) => {
      const t = obj(raw);
      return { id: t.id, template: t.template, inputs: stringMap(t.inputs) };
    }),
    runtime: {
      serve_api: or(runtime.serve_api, false),
      mcp_wrapper: or(runtime.mcp_wrapper, false),
      mcp_port: or(runtime.mcp_port, 8080),
      healthcheck_path: or(runtime.healthcheck_path, '/health'),
    },
    instructions: or(s.instructions, ''),
    knowledge: { enabled: or(knowledge.enabled, false), top_k: or(knowledge.top_k, 4) },
    memory: { conversation: or(memory.conversation, true), max_turns: or(memory.max_turns, 20) },
    permissions: {
      network: or(permissions.network, false),
      external_write: or(permissions.external_write, false),
      require_approval: strings(permissions.require_approval),
    },
    limits: {
      max_steps: or(limits.max_steps, 8),
      max_tool_calls: or(limits.max_tool_calls, 16),
      timeout_seconds: or(limits.timeout_seconds, 300),
    },
  };
  return normalized as unknown as Spec;
}

// Fields the engine declares as `float`: Python writes them with a decimal point.
const FLOAT_PATHS = new Set(['llm.temperature']);

/** Python's `repr(float)`: shortest round-trip digits, exponent below 1e-4 or from 1e16. */
export function pythonFloat(value: number): string {
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : value < 0 ? '-Infinity' : 'NaN';
  if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e16) {
    const [mantissa, exponent] = value.toExponential().split('e');
    const sign = exponent.startsWith('-') ? '-' : '+';
    const digits = exponent.replace(/^[+-]/, '').padStart(2, '0');
    return `${mantissa}e${sign}${digits}`;
  }
  const text = String(value);
  return Number.isInteger(value) ? `${text}.0` : text;
}

function serialize(value: Json | undefined, path: string, depth: number): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return FLOAT_PATHS.has(path) ? pythonFloat(value) : String(value);
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  const pad = '  '.repeat(depth + 1);
  const end = '  '.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((item) => pad + serialize(item, `${path}[]`, depth + 1)).join(',\n')}\n${end}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  if (keys.length === 0) return '{}';
  const child = (key: string) => (path ? `${path}.${key}` : key);
  // Array items share one path segment so `agents[].tools` etc. stay non-float.
  return `{\n${keys.map((key) => `${pad}${JSON.stringify(key)}: ${serialize(value[key], child(key), depth + 1)}`).join(',\n')}\n${end}}`;
}

/** `canonical_json` of the normalized spec: sorted keys, 2-space indent, trailing newline. */
export function canonicalJson(spec: Spec): string {
  return `${serialize(normalizeSpec(spec) as unknown as Json, '', 0)}\n`;
}

/** True when both specs would be stored as the same version. */
export function sameSpec(a: Spec, b: Spec): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** `sha256:<hex>` of the canonical JSON, or null when this browser has no Web Crypto. */
export async function specHash(spec: Spec): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(spec)));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}
