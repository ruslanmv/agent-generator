// Browse one version's generated files: folder tree, path filter, content search with
// marked matches, syntax-coloured viewer, copy and single-file download.
// Generated files are read-only: they change only by approving a new version.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { agents } from '@/api/endpoints';
import type { ProjectFile } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { useToast } from '@/components/ui/Toast';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { CopyButton } from '@/components/ui/layout';
import {
  ancestors,
  baseName,
  buildTree,
  filterFiles,
  fileKind,
  KIND_LABEL,
  mimeFor,
  searchContents,
  VIEW_LIMITS,
  type SearchHit,
  type TreeNode,
} from '@/lib/files';
import { bytes } from '@/lib/format';
import { findMatches, LANG_LABEL, languageFor } from '@/lib/highlight';
import { fs } from '@/lib/platform';
import { usePrefs } from '@/lib/prefs';
import { useAction, useAsync } from '@/lib/useAsync';
import { CodeView } from './CodeView';
import './files.css';

function defaultFile(files: ProjectFile[]): string | null {
  return (files.find((f) => f.path === 'README.md') ?? files.find((f) => !f.path.includes('/')) ?? files[0])?.path ?? null;
}

/** Folders collapsed by default: the vendored runtime is long and rarely what people look for. */
function initialCollapsed(files: ProjectFile[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const at = f.path.indexOf('/runtime/');
    if (at >= 0) out.add(f.path.slice(0, at + '/runtime'.length));
  }
  return out;
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const matches = findMatches(text, query);
  if (!matches.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  matches.forEach(([s, e], i) => {
    if (s > at) parts.push(<span key={`t${i}`}>{text.slice(at, s)}</span>);
    parts.push(
      <mark key={`m${i}`} className="ag-hit-mark">
        {text.slice(s, e)}
      </mark>,
    );
    at = e;
  });
  if (at < text.length) parts.push(<span key="end">{text.slice(at)}</span>);
  return <>{parts}</>;
}

function TreeItems({
  nodes,
  depth,
  selected,
  collapsed,
  expandAll,
  onSelect,
  onToggle,
}: {
  nodes: TreeNode[];
  depth: number;
  selected: string | null;
  collapsed: Set<string>;
  expandAll: boolean;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}) {
  return (
    <ul className="ag-tree">
      {nodes.map((node) => {
        const indent = { paddingLeft: 10 + depth * 14 };
        if (node.file) {
          return (
            <li key={node.path}>
              <button
                type="button"
                className="ag-tree-row"
                style={indent}
                aria-current={selected === node.path ? 'true' : undefined}
                onClick={() => onSelect(node.path)}
                title={node.path}
              >
                <Icon name="doc" size={12} />
                <span className="ag-tree-name">{node.name}</span>
                <span className="ag-tree-meta">{bytes(node.file.size)}</span>
              </button>
            </li>
          );
        }
        const open = expandAll || !collapsed.has(node.path);
        return (
          <li key={node.path}>
            <button type="button" className="ag-tree-row" style={indent} aria-expanded={open} onClick={() => onToggle(node.path)}>
              <Icon name={open ? 'chev-d' : 'chev-r'} size={12} />
              <Icon name="folder" size={12} />
              <span className="ag-tree-name">{node.name}</span>
            </button>
            {open && (
              <TreeItems
                nodes={node.children}
                depth={depth + 1}
                selected={selected}
                collapsed={collapsed}
                expandAll={expandAll}
                onSelect={onSelect}
                onToggle={onToggle}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FileExplorer({
  agentId,
  version,
  initialPath,
  height = 600,
}: {
  agentId: string;
  /** The version whose files are shown. */
  version: number;
  initialPath?: string;
  height?: number;
}) {
  const { developer } = usePrefs();
  const toast = useToast();
  const list = useAsync(() => agents.files(agentId, version), [agentId, version]);
  const files = useMemo(() => list.data ?? [], [list.data]);
  const [selected, setSelected] = useState<string | null>(initialPath ?? null);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const cache = useRef(new Map<string, string>());
  const [loadedCount, setLoadedCount] = useState(0);
  const generation = useRef(0);

  // A different version is a different set of files.
  useEffect(() => {
    generation.current += 1;
    cache.current = new Map();
    setLoadedCount(0);
    setActiveQuery('');
    setFocusLine(null);
  }, [agentId, version]);

  useEffect(() => {
    if (!list.data) return;
    setCollapsed(initialCollapsed(list.data));
    setSelected((current) => (current && list.data!.some((f) => f.path === current) ? current : defaultFile(list.data!)));
  }, [list.data]);

  const content = useAsync(async () => {
    if (!selected) return null;
    const cached = cache.current.get(selected);
    if (cached !== undefined) return cached;
    const file = await agents.file(agentId, selected, version);
    cache.current.set(selected, file.content);
    setLoadedCount(cache.current.size);
    return file.content;
  }, [agentId, version, selected]);

  const totalBytes = useMemo(() => files.reduce((sum, f) => sum + f.size, 0), [files]);
  const searchable = files.length <= VIEW_LIMITS.searchFiles && totalBytes <= VIEW_LIMITS.searchBytes;

  const loadAll = useAction(async () => {
    const run = generation.current;
    const missing = files.filter((f) => !cache.current.has(f.path));
    let next = 0;
    const worker = async () => {
      while (next < missing.length) {
        const file = missing[next++];
        const loaded = await agents.file(agentId, file.path, version);
        if (run !== generation.current) return;
        cache.current.set(file.path, loaded.content);
        setLoadedCount(cache.current.size);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  });

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) {
      setActiveQuery('');
      return;
    }
    if (cache.current.size < files.length) await loadAll.run();
    setActiveQuery(q);
  };

  const results = useMemo(
    () => (activeQuery && loadedCount >= files.length ? searchContents(cache.current, activeQuery) : null),
    [activeQuery, loadedCount, files.length],
  );

  const visible = useMemo(() => filterFiles(files, filter), [files, filter]);
  const tree = useMemo(() => buildTree(visible), [visible]);

  const open = useCallback((path: string, line: number | null = null) => {
    setSelected(path);
    setFocusLine(line);
    setCollapsed((current) => {
      const next = new Set(current);
      for (const folder of ancestors(path)) next.delete(folder);
      return next;
    });
  }, []);

  const toggle = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  if (list.loading) return <Loading label="Loading files…" />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} title="Couldn't load the files" />;
  if (!files.length) return <Notice>This version has no generated files.</Notice>;

  const entry = files.find((f) => f.path === selected) ?? null;
  const language = entry ? languageFor(entry.path, entry.language) : 'text';
  const kind = entry ? fileKind(entry.path) : null;
  const text = content.data ?? null;

  const downloadFile = async () => {
    if (!entry || text === null) return;
    await fs.saveFile(baseName(entry.path), new TextEncoder().encode(text), mimeFor(entry.path));
    toast(`Saved ${baseName(entry.path)}`);
  };

  return (
    <div className="ag-explorer" style={{ minHeight: Math.min(height, 420) }}>
      <div className="ag-explorer-side" style={{ maxHeight: height }}>
        <div className="ag-explorer-tools">
          <Input
            placeholder="Filter by path…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter files by path"
          />
          <form onSubmit={search} className="ag-row" style={{ gap: 6 }} role="search">
            <Input
              placeholder="Search file contents…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search file contents"
              disabled={!searchable}
            />
            <Button size="sm" variant="ghost" type="submit" disabled={!searchable || loadAll.busy} aria-label="Search">
              <Icon name="search" size={13} />
            </Button>
          </form>
          {!searchable && (
            <div className="ag-small">
              Content search is off for this version ({files.length} files, {bytes(totalBytes)}). Download the ZIP to search it locally.
            </div>
          )}
          {loadAll.busy && (
            <div className="ag-small" role="status">
              Loading files for search… {loadedCount}/{files.length}
            </div>
          )}
          <InlineError error={loadAll.error} />
        </div>
        {results && (
          <div>
            <div className="ag-row ag-small" style={{ padding: '6px 10px', justifyContent: 'space-between' }} role="status">
              <span>
                {results.hits.length}
                {results.truncated ? '+' : ''} {results.hits.length === 1 ? 'match' : 'matches'} for “{activeQuery}”
              </span>
              <button type="button" className="ag-link" style={{ border: 0, background: 'none', cursor: 'pointer', fontSize: 12 }} onClick={() => setActiveQuery('')}>
                Clear
              </button>
            </div>
            {results.hits.length > 0 && (
              <ul className="ag-hits">
                {results.hits.map((hit: SearchHit) => (
                  <li key={`${hit.path}:${hit.line}`}>
                    <button type="button" onClick={() => open(hit.path, hit.line)}>
                      <span className="ag-hit-path">
                        {hit.path}:{hit.line}
                      </span>
                      <span className="ag-hit-text">
                        <Highlighted text={hit.text.trim()} query={activeQuery} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <nav className="ag-explorer-tree" aria-label="Files">
          {visible.length === 0 ? (
            <div className="ag-small" style={{ padding: '8px 12px' }}>
              No file matches “{filter}”.
            </div>
          ) : (
            <TreeItems
              nodes={tree}
              depth={0}
              selected={selected}
              collapsed={collapsed}
              expandAll={Boolean(filter.trim())}
              onSelect={(path) => open(path)}
              onToggle={toggle}
            />
          )}
        </nav>
        <div className="ag-explorer-foot ag-small">
          {files.length} files · {bytes(totalBytes)} · read-only
        </div>
      </div>

      <div className="ag-explorer-main">
        {entry ? (
          <>
            <div className="ag-explorer-head">
              <span className="ag-explorer-path">{entry.path}</span>
              <Pill mono>{LANG_LABEL[language]}</Pill>
              {kind && kind !== 'code' && <Pill variant={kind === 'validation' || kind === 'manifest' ? 'accent' : 'default'}>{KIND_LABEL[kind]}</Pill>}
              <span className="ag-small">{bytes(entry.size)}</span>
              {developer && (
                <span className="ag-small ag-mono" title={entry.sha256}>
                  {entry.sha256.slice(0, 19)}…
                </span>
              )}
              <span className="ag-row" style={{ gap: 6, marginLeft: 'auto' }}>
                {text !== null && <CopyButton text={text} label="Copy file" />}
                <Button size="sm" variant="ghost" onClick={() => void downloadFile()} disabled={text === null} style={{ height: 26, padding: '0 8px', fontSize: 12 }}>
                  <Icon name="download" size={12} /> Download
                </Button>
              </span>
            </div>
            <div className="ag-explorer-body">
              {content.loading && <Loading padded={false} label="Loading file…" />}
              {content.error && <ErrorState error={content.error} onRetry={content.reload} title="Couldn't load this file" />}
              {text !== null &&
                (text.length > VIEW_LIMITS.renderBytes ? (
                  <Notice tone="warn" title="Too large to display">
                    This file is {bytes(entry.size)}. Copy or download it to read it.
                  </Notice>
                ) : (
                  <CodeView
                    content={text}
                    language={language}
                    query={activeQuery}
                    focusLine={focusLine}
                    maxHeight={height - 70}
                    label={`Contents of ${entry.path}`}
                  />
                ))}
            </div>
          </>
        ) : (
          <div className="ag-explorer-body ag-small">Choose a file.</div>
        )}
      </div>
    </div>
  );
}
