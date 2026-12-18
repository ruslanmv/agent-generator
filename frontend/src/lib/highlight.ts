// A small, dependency-free syntax highlighter for generated project files.
//
// It tokenises line by line (keeping the little state needed for Python triple-quoted
// strings and Markdown code fences) into classes styled by `.ag-tk-*` in global.css.
// It is a reading aid, not a parser: unknown input degrades to plain text.

export type Lang = 'python' | 'yaml' | 'json' | 'toml' | 'markdown' | 'dockerfile' | 'text';
export type TokenClass = 'kw' | 'str' | 'com' | 'num' | 'key' | 'fn';

export interface Token {
  text: string;
  cls: TokenClass | null;
}

export const LANG_LABEL: Record<Lang, string> = {
  python: 'Python',
  yaml: 'YAML',
  json: 'JSON',
  toml: 'TOML',
  markdown: 'Markdown',
  dockerfile: 'Dockerfile',
  text: 'Text',
};

/** Language of a file from its path (the server's hint is used when it is known). */
export function languageFor(path: string, hint?: string | null): Lang {
  const name = path.split('/').pop() ?? path;
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower.endsWith('.dockerfile')) return 'dockerfile';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json') || lower.endsWith('.ipynb') || lower.endsWith('.code-workspace')) return 'json';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.md')) return 'markdown';
  if (hint && hint in LANG_LABEL) return hint as Lang;
  return 'text';
}

type Rule = [RegExp, TokenClass | null | ((match: string, prev: Token[]) => TokenClass | null)];

const PY_KEYWORDS = new Set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self'.split(' '),
);
const DOCKER_INSTRUCTIONS = new Set(
  'FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL'.split(' '),
);

function scan(line: string, rules: Rule[], start = 0, into: Token[] = []): Token[] {
  const tokens = into;
  let pos = start;
  let plain = '';
  const flush = () => {
    if (plain) tokens.push({ text: plain, cls: null });
    plain = '';
  };
  outer: while (pos < line.length) {
    for (const [pattern, kind] of rules) {
      pattern.lastIndex = pos;
      const m = pattern.exec(line);
      if (m && m.index === pos && m[0].length > 0) {
        flush();
        const cls = typeof kind === 'function' ? kind(m[0], tokens) : kind;
        tokens.push({ text: m[0], cls });
        pos += m[0].length;
        continue outer;
      }
    }
    plain += line[pos];
    pos++;
  }
  flush();
  return tokens;
}

const sticky = (source: string, flags = '') => new RegExp(source, `y${flags}`);

const STRING_DQ = sticky(String.raw`"(?:[^"\\]|\\.)*"?`);
const STRING_SQ = sticky(String.raw`'(?:[^'\\]|\\.)*'?`);
const NUMBER = sticky(String.raw`(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b`);

const PY_RULES: Rule[] = [
  [sticky('#.*'), 'com'],
  [sticky(String.raw`[rRbBuUfF]{0,2}(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)`), 'str'],
  [NUMBER, 'num'],
  [sticky(String.raw`@[\w.]+`), 'fn'],
  [
    sticky(String.raw`[A-Za-z_]\w*`),
    (word, prev) => {
      if (PY_KEYWORDS.has(word)) return 'kw';
      const before = [...prev].reverse().find((t) => t.text.trim() !== '');
      if (before && (before.text === 'def' || before.text === 'class')) return 'fn';
      return null;
    },
  ],
];

function python(line: string, state: { triple: string | null }): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos <= line.length) {
    if (state.triple) {
      const end = line.indexOf(state.triple, pos);
      if (end < 0) {
        if (pos < line.length) tokens.push({ text: line.slice(pos), cls: 'str' });
        return tokens;
      }
      tokens.push({ text: line.slice(pos, end + 3), cls: 'str' });
      pos = end + 3;
      state.triple = null;
      continue;
    }
    // Find the next triple quote that is not inside a comment or ordinary string.
    const rest = line.slice(pos);
    const re = /#|[rRbBuUfF]{0,2}("""|''')|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?/g;
    let triple: RegExpExecArray | null = null;
    for (let m = re.exec(rest); m; m = re.exec(rest)) {
      if (m[0] === '#') break;
      if (m[1]) {
        triple = m;
        break;
      }
    }
    if (!triple) {
      scan(line, PY_RULES, pos, tokens);
      return tokens;
    }
    const at = pos + triple.index;
    if (at > pos) scan(line.slice(0, at), PY_RULES, pos, tokens);
    const quote = triple[1];
    const close = line.indexOf(quote, at + triple[0].length);
    if (close < 0) {
      tokens.push({ text: line.slice(at), cls: 'str' });
      state.triple = quote;
      return tokens;
    }
    tokens.push({ text: line.slice(at, close + 3), cls: 'str' });
    pos = close + 3;
  }
  return tokens;
}

const VALUE_RULES: Rule[] = [
  [sticky(String.raw`\s#.*`), 'com'],
  [STRING_DQ, 'str'],
  [STRING_SQ, 'str'],
  [sticky(String.raw`(?:true|false|null|yes|no|on|off|~)(?![\w-])`, 'i'), 'kw'],
  [NUMBER, 'num'],
];

function yaml(line: string): Token[] {
  if (/^\s*#/.test(line) || /^(---|\.\.\.)\s*$/.test(line)) return [{ text: line, cls: 'com' }];
  const m = /^(\s*(?:-\s+)?)((?:"[^"]*"|'[^']*'|[^\s:#'"][^:#]*?))(\s*:)(?=\s|$)/.exec(line);
  if (!m) return scan(line, VALUE_RULES);
  const tokens: Token[] = [];
  if (m[1]) tokens.push({ text: m[1], cls: null });
  tokens.push({ text: m[2], cls: 'key' });
  tokens.push({ text: m[3], cls: null });
  return scan(line, VALUE_RULES, m[0].length, tokens);
}

const JSON_RULES: Rule[] = [
  [sticky(String.raw`"(?:[^"\\]|\\.)*"(?=\s*:)`), 'key'],
  [STRING_DQ, 'str'],
  [sticky(String.raw`(?:true|false|null)\b`), 'kw'],
  [sticky(String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`), 'num'],
];

const TOML_RULES: Rule[] = [
  [sticky('#.*'), 'com'],
  [STRING_DQ, 'str'],
  [STRING_SQ, 'str'],
  [sticky(String.raw`(?:true|false)\b`), 'kw'],
  [NUMBER, 'num'],
];

function toml(line: string): Token[] {
  if (/^\s*\[\[?[^\]]*\]\]?\s*(#.*)?$/.test(line)) {
    const m = /^(\s*\[\[?[^\]]*\]\]?)(.*)$/.exec(line)!;
    return [{ text: m[1], cls: 'key' }, ...(m[2] ? scan(m[2], TOML_RULES) : [])];
  }
  const m = /^(\s*)([A-Za-z0-9_.\-"']+)(\s*=)/.exec(line);
  if (!m) return scan(line, TOML_RULES);
  const tokens: Token[] = [];
  if (m[1]) tokens.push({ text: m[1], cls: null });
  tokens.push({ text: m[2], cls: 'key' }, { text: m[3], cls: null });
  return scan(line, TOML_RULES, m[0].length, tokens);
}

const DOCKER_RULES: Rule[] = [
  [STRING_DQ, 'str'],
  [STRING_SQ, 'str'],
  [sticky(String.raw`\$\{?\w+\}?`), 'key'],
  [sticky(String.raw`--[\w-]+`), 'fn'],
];

function dockerfile(line: string): Token[] {
  if (/^\s*#/.test(line)) return [{ text: line, cls: 'com' }];
  const m = /^(\s*)([A-Za-z]+)(?=\s|$)/.exec(line);
  if (m && DOCKER_INSTRUCTIONS.has(m[2].toUpperCase())) {
    const tokens: Token[] = [];
    if (m[1]) tokens.push({ text: m[1], cls: null });
    tokens.push({ text: m[2], cls: 'kw' });
    return scan(line, DOCKER_RULES, m[0].length, tokens);
  }
  return scan(line, DOCKER_RULES);
}

const MD_INLINE: Rule[] = [
  [sticky('`[^`]+`'), 'str'],
  [sticky(String.raw`\*\*[^*]+\*\*`), 'fn'],
  [sticky(String.raw`\[[^\]]+\]\([^)]+\)`), 'key'],
];

function markdown(line: string, state: { fence: boolean }): Token[] {
  if (/^\s*(```|~~~)/.test(line)) {
    state.fence = !state.fence;
    return [{ text: line, cls: 'com' }];
  }
  if (state.fence) return line ? [{ text: line, cls: 'str' }] : [];
  if (/^#{1,6}\s/.test(line)) return [{ text: line, cls: 'kw' }];
  const list = /^(\s*(?:[-*+]|\d+\.)\s)/.exec(line);
  if (list) return scan(line, MD_INLINE, list[0].length, [{ text: list[0], cls: 'num' }]);
  return scan(line, MD_INLINE);
}

/** Tokens for every line of a file. */
export function highlightLines(lines: string[], lang: Lang): Token[][] {
  const pyState = { triple: null as string | null };
  const mdState = { fence: false };
  return lines.map((line) => {
    switch (lang) {
      case 'python':
        return python(line, pyState);
      case 'yaml':
        return yaml(line);
      case 'json':
        return scan(line, JSON_RULES);
      case 'toml':
        return toml(line);
      case 'dockerfile':
        return dockerfile(line);
      case 'markdown':
        return markdown(line, mdState);
      default:
        return line ? [{ text: line, cls: null }] : [];
    }
  });
}

export interface Segment {
  text: string;
  cls: TokenClass | null;
  mark: boolean;
}

/** Ranges [start, end) of every case-insensitive occurrence of `query` in `line`. */
export function findMatches(line: string, query: string): Array<[number, number]> {
  if (!query) return [];
  const hay = line.toLowerCase();
  const needle = query.toLowerCase();
  const out: Array<[number, number]> = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
    out.push([at, at + needle.length]);
  }
  return out;
}

/** Split tokens at match boundaries so matches can be marked without losing colours. */
export function markTokens(tokens: Token[], matches: Array<[number, number]>): Segment[] {
  if (!matches.length) return tokens.map((t) => ({ ...t, mark: false }));
  const out: Segment[] = [];
  let offset = 0;
  for (const token of tokens) {
    const end = offset + token.text.length;
    let cursor = offset;
    for (const [ms, me] of matches) {
      if (me <= cursor || ms >= end) continue;
      const s = Math.max(ms, cursor);
      const e = Math.min(me, end);
      if (s > cursor) out.push({ text: token.text.slice(cursor - offset, s - offset), cls: token.cls, mark: false });
      out.push({ text: token.text.slice(s - offset, e - offset), cls: token.cls, mark: true });
      cursor = e;
    }
    if (cursor < end) out.push({ text: token.text.slice(cursor - offset), cls: token.cls, mark: false });
    offset = end;
  }
  return out;
}
