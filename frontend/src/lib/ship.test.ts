import { describe, expect, it } from 'vitest';
import type { CatalogTool, ProjectFile, Spec } from '@/api/types';
import { ancestors, buildTree, compareFileLists, fileKind, filterFiles, searchContents } from './files';
import {
  checkSpecHash,
  curlExample,
  defaultCommand,
  dockerCommands,
  envTemplate,
  hfNameProblems,
  hfPushCommands,
  imageRefProblems,
  parseDockerfile,
  parseManifest,
  parseValidationReport,
  registryCommands,
  requiredSecretNames,
  sha256Hex,
  shellQuote,
} from './ship';

const file = (path: string, sha = path): ProjectFile => ({ path, size: 1, language: 'text', sha256: `sha256:${sha}` });

describe('file tree and kinds', () => {
  const files = [file('README.md'), file('src/pkg/runtime/a.py'), file('src/pkg/__init__.py'), file('Dockerfile'), file('tests/test_agent.py')];

  it('builds folders first, alphabetically', () => {
    const tree = buildTree(files);
    expect(tree.map((n) => n.name)).toEqual(['src', 'tests', 'Dockerfile', 'README.md']);
    const pkg = tree[0].children[0];
    expect(pkg.path).toBe('src/pkg');
    expect(pkg.children.map((n) => n.name)).toEqual(['runtime', '__init__.py']);
    expect(pkg.children[0].children[0].file?.path).toBe('src/pkg/runtime/a.py');
  });

  it('filters by every word and lists ancestors', () => {
    expect(filterFiles(files, 'pkg py').map((f) => f.path)).toEqual(['src/pkg/runtime/a.py', 'src/pkg/__init__.py']);
    expect(filterFiles(files, '')).toBe(files);
    expect(ancestors('a/b/c.py')).toEqual(['a', 'a/b']);
  });

  it('tells evidence apart from code', () => {
    expect(fileKind('agent.manifest.json')).toBe('manifest');
    expect(fileKind('validation-report.json')).toBe('validation');
    expect(fileKind('src/helper/agent.spec.json')).toBe('spec');
    expect(fileKind('tests/test_agent.py')).toBe('test');
    expect(fileKind('src/helper/runtime/llm.py')).toBe('runtime');
    expect(fileKind('src/helper/main.py')).toBe('code');
    expect(fileKind('README.md')).toBe('docs');
    expect(fileKind('Dockerfile')).toBe('config');
  });

  it('compares versions by content hash', () => {
    const changes = compareFileLists([file('a', '1'), file('b', '2'), file('c', '3')], [file('a', '1'), file('b', 'X'), file('d', '4')]);
    expect(changes.map((c) => [c.path, c.status])).toEqual([
      ['a', 'same'],
      ['b', 'changed'],
      ['c', 'removed'],
      ['d', 'added'],
    ]);
  });

  it('searches loaded contents case-insensitively with a cap', () => {
    const contents = new Map([
      ['b.py', 'x = 1\nAgent here\n'],
      ['a.md', 'agent\nnone\nAGENT'],
    ]);
    expect(searchContents(contents, 'agent').hits.map((h) => [h.path, h.line])).toEqual([
      ['a.md', 1],
      ['a.md', 3],
      ['b.py', 2],
    ]);
    expect(searchContents(contents, 'agent', 2)).toMatchObject({ truncated: true });
    expect(searchContents(contents, '  ').hits).toEqual([]);
  });
});

describe('Hugging Face names', () => {
  it('accepts valid names', () => {
    expect(hfNameProblems('my-org', 'namespace')).toEqual([]);
    expect(hfNameProblems('agent_v2.demo', 'name')).toEqual([]);
  });

  it('explains invalid names', () => {
    expect(hfNameProblems('', 'name')).toEqual(['Space name is required.']);
    expect(hfNameProblems('bad name', 'name')[0]).toMatch(/letters, digits/);
    expect(hfNameProblems('-x', 'name')[0]).toMatch(/Start and end/);
    expect(hfNameProblems('a--b', 'name')).toContain("Do not use '--' or '..'.");
    expect(hfNameProblems('repo.git', 'name')).toContain("Do not end with '.git'.");
    expect(hfNameProblems('x'.repeat(97), 'namespace')[0]).toMatch(/96/);
  });
});

describe('secrets and environment', () => {
  const catalog = [
    { name: 'send_webhook', credentials: ['AGENT_WEBHOOK_URL'] },
    { name: 'calculator', credentials: [] },
  ] as unknown as CatalogTool[];

  it('derives secret names from the catalogue, never from the spec text', () => {
    const spec = { tools: [{ id: 'hook', template: 'send_webhook', inputs: {} }, { id: 'calc', template: 'calculator', inputs: {} }] } as unknown as Spec;
    expect(requiredSecretNames(spec, catalog)).toEqual(['AGENT_WEBHOOK_URL']);
    expect(requiredSecretNames(null, catalog)).toEqual([]);
  });

  it('reads manifest facts and survives bad input', () => {
    const info = parseManifest(JSON.stringify({ package: 'helper', required_env: ['A'], optional_env: ['B'], tool_secrets: ['C', 3] }));
    expect(info).toMatchObject({ package: 'helper', requiredEnv: ['A'], optionalEnv: ['B'], toolSecrets: ['C'] });
    expect(parseManifest('{not json')).toBeNull();
    expect(parseManifest(null)).toBeNull();
  });

  it('writes a names-only .env template without duplicates', () => {
    const text = envTemplate('helper v2', [
      { heading: 'Model', names: ['AGENT_LLM_BASE_URL', 'AGENT_LLM_API_KEY'] },
      { heading: 'Tools', names: ['AGENT_WEBHOOK_URL', 'AGENT_LLM_API_KEY'] },
      { heading: 'Empty', names: [] },
    ]);
    expect(text).toBe(
      '# .env template for helper v2.\n# Names only: fill in the values on your machine and never commit this file.\n\n' +
        '# Model\nAGENT_LLM_BASE_URL=\nAGENT_LLM_API_KEY=\n\n# Tools\nAGENT_WEBHOOK_URL=\n',
    );
    expect(text.split('\n').filter((l) => l.includes('=')).every((l) => l.endsWith('='))).toBe(true);
  });
});

describe('validation report', () => {
  it('reads the recorded checks', () => {
    const report = parseValidationReport(
      JSON.stringify({ valid: true, checks: [{ name: 'python syntax', status: 'passed' }, null], errors: [], warnings: ['w'], note: 'Static checks only.' }),
    );
    expect(report).toEqual({ valid: true, checks: [{ name: 'python syntax', status: 'passed' }], errors: [], warnings: ['w'], note: 'Static checks only.' });
    expect(parseValidationReport('nope')).toBeNull();
  });
});

describe('Dockerfile and commands', () => {
  const dockerfile = `FROM python:3.12-slim\n# comment\nWORKDIR /app\nRUN pip install \\\n  .\nUSER agent\nWORKDIR /data\nENTRYPOINT ["python", "-m", "helper"]\nCMD ["info"]\n`;

  it('reads what the image does', () => {
    const info = parseDockerfile(dockerfile);
    expect(info).toEqual({ base: 'python:3.12-slim', expose: [], entrypoint: ['python', '-m', 'helper'], cmd: ['info'], user: 'agent', workdir: '/data' });
    expect(defaultCommand(info)).toBe('python -m helper info');
    expect(parseDockerfile('FROM x\nEXPOSE 8080 9000/tcp\nCMD python app.py').expose).toEqual([8080, 9000]);
    expect(defaultCommand(parseDockerfile('CMD python app.py'))).toBe("/bin/sh -c 'python app.py'");
  });

  it('quotes shell values only when needed', () => {
    expect(shellQuote('helper-v1.zip')).toBe('helper-v1.zip');
    expect(shellQuote("it's x")).toBe("'it'\\''s x'");
  });

  it('prints the build and run commands for a version', () => {
    expect(dockerCommands({ archive: 'helper-v2.zip', root: 'helper', version: 2, runnable: true })).toBe(
      'unzip helper-v2.zip\ncd helper\ncp .env.example .env            # then fill in the values\ndocker build -t helper:v2 .\n' +
        'docker run --rm --env-file .env helper:v2 info\n' +
        'docker run --rm --env-file .env -v "$PWD/knowledge:/data/knowledge" helper:v2 run "your request"\n',
    );
    expect(registryCommands('helper:v2', 'ghcr.io/me/helper:v2')).toBe(
      'docker login ghcr.io\ndocker tag helper:v2 ghcr.io/me/helper:v2\ndocker push ghcr.io/me/helper:v2\n',
    );
    expect(registryCommands('helper:v2', 'me/helper:v2').startsWith('docker login\n')).toBe(true);
    expect(imageRefProblems('ghcr.io/me/helper:v2')).toEqual([]);
    expect(imageRefProblems('Helper')).toHaveLength(1);
    expect(imageRefProblems('')).toHaveLength(1);
  });

  it('prints curl and git push commands', () => {
    expect(curlExample('https://x/api/v1/published/a/runs', 'agk_k')).toContain('-H "Authorization: Bearer agk_k"');
    const push = hfPushCommands({ namespace: 'me', name: 'helper', archive: 'helper-v2-hf-space.zip', root: 'helper', version: 2, hash: 'sha256:0123456789abcdef0123' });
    expect(push.split('\n')[0]).toBe('git clone https://huggingface.co/spaces/me/helper');
    expect(push).toContain("git commit -m 'helper v2 (sha256:0123456789ab)'");
  });
});

describe('verification', () => {
  it('compares the specification hash the server sent', () => {
    expect(checkSpecHash('sha256:a', 'sha256:a').state).toBe('match');
    expect(checkSpecHash('sha256:a', 'sha256:b')).toEqual({ state: 'mismatch', expected: 'sha256:a', received: 'sha256:b' });
    expect(checkSpecHash('sha256:a', null).state).toBe('missing');
  });

  it('hashes downloaded bytes', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
