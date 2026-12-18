import { describe, expect, it } from 'vitest';
import { findMatches, highlightLines, languageFor, markTokens, type Lang, type Token } from './highlight';

const classes = (line: string, lang: Lang) =>
  highlightLines([line], lang)[0].filter((t) => t.cls).map((t) => [t.cls, t.text]);

const joined = (tokens: Token[][]) => tokens.map((line) => line.map((t) => t.text).join(''));

describe('languageFor', () => {
  it('detects languages from file names', () => {
    expect(languageFor('Dockerfile')).toBe('dockerfile');
    expect(languageFor('src/a/main.py')).toBe('python');
    expect(languageFor('helper.yaml')).toBe('yaml');
    expect(languageFor('agent.manifest.json')).toBe('json');
    expect(languageFor('pyproject.toml')).toBe('toml');
    expect(languageFor('README.md')).toBe('markdown');
    expect(languageFor('.env.example')).toBe('text');
    expect(languageFor('x.code-workspace')).toBe('json');
  });
});

describe('highlightLines', () => {
  it('never changes the text', () => {
    const lines = ['def f(x):  # c', '    return "a\\"b" + 1.5', 'x = """doc', 'still doc', 'end""" + y'];
    for (const lang of ['python', 'yaml', 'json', 'toml', 'markdown', 'dockerfile', 'text'] as Lang[]) {
      expect(joined(highlightLines(lines, lang))).toEqual(lines);
    }
  });

  it('colours Python keywords, names, strings, numbers and comments', () => {
    expect(classes('def run(x=1):  # go', 'python')).toEqual([
      ['kw', 'def'],
      ['fn', 'run'],
      ['num', '1'],
      ['com', '# go'],
    ]);
    expect(classes("@dataclass", 'python')).toEqual([['fn', '@dataclass']]);
    expect(classes('s = f"hi {x}"', 'python')).toEqual([['str', 'f"hi {x}"']]);
  });

  it('keeps triple-quoted strings across lines', () => {
    const tokens = highlightLines(['"""Start', 'middle # not a comment', 'end""" # real'], 'python');
    expect(tokens[1]).toEqual([{ text: 'middle # not a comment', cls: 'str' }]);
    expect(tokens[2][0]).toEqual({ text: 'end"""', cls: 'str' });
    expect(tokens[2].at(-1)).toEqual({ text: '# real', cls: 'com' });
  });

  it('colours YAML keys and values', () => {
    expect(classes('name: "helper"  # n', 'yaml')).toEqual([
      ['key', 'name'],
      ['str', '"helper"'],
      ['com', ' # n'],
    ]);
    expect(classes('  - hidden: false', 'yaml')).toEqual([
      ['key', 'hidden'],
      ['kw', 'false'],
    ]);
  });

  it('colours JSON keys separately from string values', () => {
    expect(classes('  "valid": true, "n": 2, "s": "x"', 'json')).toEqual([
      ['key', '"valid"'],
      ['kw', 'true'],
      ['key', '"n"'],
      ['num', '2'],
      ['key', '"s"'],
      ['str', '"x"'],
    ]);
  });

  it('colours TOML sections and Dockerfile instructions', () => {
    expect(classes('[project]', 'toml')).toEqual([['key', '[project]']]);
    expect(classes('name = "helper"', 'toml')).toEqual([
      ['key', 'name'],
      ['str', '"helper"'],
    ]);
    expect(classes('ENTRYPOINT ["python", "-m", "helper"]', 'dockerfile')[0]).toEqual(['kw', 'ENTRYPOINT']);
    expect(classes('# comment', 'dockerfile')).toEqual([['com', '# comment']]);
  });

  it('treats Markdown fences as code', () => {
    const tokens = highlightLines(['# Title', '```bash', 'pip install .', '```', 'Use `x`.'], 'markdown');
    expect(tokens[0][0].cls).toBe('kw');
    expect(tokens[2]).toEqual([{ text: 'pip install .', cls: 'str' }]);
    expect(tokens[4].find((t) => t.cls === 'str')?.text).toBe('`x`');
  });
});

describe('search marks', () => {
  it('finds case-insensitive matches', () => {
    expect(findMatches('Agent agent AGENT', 'agent')).toEqual([
      [0, 5],
      [6, 11],
      [12, 17],
    ]);
    expect(findMatches('abc', '')).toEqual([]);
  });

  it('splits tokens at match boundaries and keeps their classes', () => {
    const tokens: Token[] = [
      { text: 'def', cls: 'kw' },
      { text: ' ', cls: null },
      { text: 'define', cls: 'fn' },
    ];
    const segments = markTokens(tokens, findMatches('def define', 'ef d'));
    expect(segments.map((s) => s.text).join('')).toBe('def define');
    expect(segments.filter((s) => s.mark).map((s) => [s.text, s.cls])).toEqual([
      ['ef', 'kw'],
      [' ', null],
      ['d', 'fn'],
    ]);
  });
});
