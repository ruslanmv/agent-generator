// Identifiers for new agents, tasks and tools: snake_case and unique within their kind.
//
// Tool ids are sent to the model as function names, so every id stays within
// [A-Za-z0-9_-] and at most 64 characters.

export const SNAKE_ID = /^[a-z][a-z0-9_]*$/;
export const MAX_ID_LENGTH = 64;
/** What the runtime can use as a tool (function) name. */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A snake_case id from free text ("Write the report" → "write_the_report"). */
export function snakeId(text: string, fallback = 'item'): string {
  const base = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/g, '');
  const id = base || fallback;
  return /^[a-z]/.test(id) ? id : `${fallback}_${id}`.slice(0, 40);
}

/** `base`, or `base_2`, `base_3`… — the first one not in `taken`. */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = base.slice(0, MAX_ID_LENGTH - 4);
  if (!used.has(root)) return root;
  for (let n = 2; ; n += 1) {
    const candidate = `${root}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** Why `id` cannot be used as a new id, or null when it can. */
export function idProblem(id: string, taken: Iterable<string>): string | null {
  if (!id) return 'Enter an id.';
  if (id.length > MAX_ID_LENGTH) return `Use at most ${MAX_ID_LENGTH} characters.`;
  if (!SNAKE_ID.test(id)) return 'Use lowercase letters, digits and underscores, starting with a letter.';
  if (new Set(taken).has(id)) return 'Another item already uses this id.';
  return null;
}
