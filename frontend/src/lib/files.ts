// Helpers for browsing a version's generated files: a folder tree from flat paths,
// what each file is (code, manifest, validation evidence…), comparing two versions'
// file lists, and searching loaded file contents.

import type { ProjectFile } from '@/api/types';

export interface TreeNode {
  name: string;
  /** Full path ("src/pkg" for a folder, "src/pkg/a.py" for a file). */
  path: string;
  file: ProjectFile | null;
  children: TreeNode[];
}

/** Folders first, then files, each alphabetical (case-insensitive). */
function sortNodes(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => {
    if (!a.file !== !b.file) return a.file ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  for (const node of nodes) sortNodes(node.children);
  return nodes;
}

export function buildTree(files: ProjectFile[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', file: null, children: [] };
  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join('/');
      const leaf = i === parts.length - 1;
      let child = node.children.find((c) => c.name === part && !c.file === !leaf);
      if (!child) {
        child = { name: part, path, file: leaf ? file : null, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  return sortNodes(root.children);
}

/** The folders that contain `path` ("a/b/c.py" → ["a", "a/b"]). */
export function ancestors(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Files whose path contains every word of the filter (case-insensitive). */
export function filterFiles(files: ProjectFile[], filter: string): ProjectFile[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return files;
  return files.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
}

export type FileKind = 'spec' | 'manifest' | 'validation' | 'test' | 'config' | 'docs' | 'code' | 'runtime';

export const KIND_LABEL: Record<FileKind, string> = {
  spec: 'specification',
  manifest: 'manifest',
  validation: 'validation evidence',
  test: 'test',
  config: 'configuration',
  docs: 'documentation',
  code: 'code',
  runtime: 'vendored runtime',
};

/** What a generated file is, so evidence (manifest, validation, tests) stands apart from code. */
export function fileKind(path: string): FileKind {
  const name = path.split('/').pop() ?? path;
  if (name === 'agent.spec.json') return 'spec';
  if (name === 'agent.manifest.json') return 'manifest';
  if (name === 'validation-report.json') return 'validation';
  if (path.startsWith('tests/') || /(^|\/)test_[^/]*\.py$/.test(path)) return 'test';
  if (/\/runtime\//.test(path)) return 'runtime';
  if (name.endsWith('.md')) return 'docs';
  if (/\.py$/.test(name)) return 'code';
  return 'config';
}

export type ChangeStatus = 'added' | 'removed' | 'changed' | 'same';

export interface FileChange {
  path: string;
  status: ChangeStatus;
  before: ProjectFile | null;
  after: ProjectFile | null;
}

/** Compare two versions' file lists by content hash. Sorted by path. */
export function compareFileLists(before: ProjectFile[], after: ProjectFile[]): FileChange[] {
  const old = new Map(before.map((f) => [f.path, f]));
  const now = new Map(after.map((f) => [f.path, f]));
  const paths = [...new Set([...old.keys(), ...now.keys()])].sort();
  return paths.map((path) => {
    const a = old.get(path) ?? null;
    const b = now.get(path) ?? null;
    const status: ChangeStatus = !a ? 'added' : !b ? 'removed' : a.sha256 === b.sha256 ? 'same' : 'changed';
    return { path, status, before: a, after: b };
  });
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** Every line of the loaded files that contains `query` (case-insensitive), capped. */
export function searchContents(contents: Map<string, string>, query: string, limit = 300): { hits: SearchHit[]; truncated: boolean } {
  const needle = query.trim().toLowerCase();
  const hits: SearchHit[] = [];
  if (!needle) return { hits, truncated: false };
  for (const path of [...contents.keys()].sort()) {
    const lines = (contents.get(path) ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        if (hits.length >= limit) return { hits, truncated: true };
        hits.push({ path, line: i + 1, text: lines[i] });
      }
    }
  }
  return { hits, truncated: false };
}

/** Size guards for the viewer. */
export const VIEW_LIMITS = {
  /** Above this, lines are shown without colours. */
  highlightBytes: 200 * 1024,
  highlightLines: 4000,
  /** Above this, the file is not rendered (copy and download still work). */
  renderBytes: 1024 * 1024,
  /** Content search loads at most this much. */
  searchBytes: 4 * 1024 * 1024,
  searchFiles: 250,
};

export function baseName(path: string): string {
  return path.split('/').pop() ?? path;
}

export function mimeFor(path: string): string {
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.md')) return 'text/markdown';
  if (path.endsWith('.yaml') || path.endsWith('.yml')) return 'application/yaml';
  return 'text/plain';
}
