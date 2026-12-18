// The Pipeline editor for one project: canvas (or list), node library, inspector, validation,
// undo/redo and saving the draft as a new immutable version.
//
// The graph is derived from the draft spec, which starts as the project's current version.
// Positions are layout only (this device, this account) and never reach the spec or its hash.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { agents as agentsApi } from '@/api/endpoints';
import type { Agent, CatalogTool, VersionDetail } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { ErrorState, Notice } from '@/components/ui/feedback';
import { Segmented } from '@/components/ui/forms';
import { Page } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { deriveGraph } from '@/lib/graph/derive';
import { addAgent, addCatalogTool, addTask, connect, connectProblem, disconnect, removeNode, renameId, renamedKey, type EditResult } from '@/lib/graph/edit';
import { autoLayout, graphBounds, NODE_SIZE, resolvePositions } from '@/lib/graph/layout';
import { browserStore, layoutKey, readPositions, writePositions } from '@/lib/graph/storage';
import { parseNodeKey, type Point, type Positions, type Selection } from '@/lib/graph/types';
import { countIssues, issuesByTarget, validateSpec, type Issue } from '@/lib/graph/validate';
import { fitView, openingView, revealRect, zoomAt, ZOOM_STEP, type View } from '@/lib/graph/viewport';
import { projectPath } from '@/lib/navigation';
import { permissionsOf } from '@/lib/spec-edit';
import { usePrefs } from '@/lib/prefs';
import { useCapabilities, useSession } from '@/lib/session';
import { hasMod, isApple, isTyping } from '@/lib/shortcuts';
import { useAction } from '@/lib/useAsync';
import { useMediaQuery } from '@/lib/use-media';
import { Canvas } from './Canvas';
import { PipelineContext, type PipelineContextValue } from './context';
import { Inspector } from './Inspector';
import { connectionSentence, nodeName, shortHash } from './labels';
import { Library } from './Library';
import { ListView } from './ListView';
import { HashText, SaveDialog, SpecDiff, type SaveResult } from './SaveDialog';
import { usePipelineDraft, type DraftBase } from './usePipelineDraft';
import { ValidationPanel } from './ValidationPanel';

type Mode = 'canvas' | 'list';
const MODE_KEY = 'ag.pipeline.mode';
const LIBRARY_KEY = 'ag.pipeline.library';

function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

export function PipelineEditor({ agent, setAgent }: { agent: Agent; setAgent: (agent: Agent) => void }) {
  const version = agent.current_version;
  if (!version) {
    return (
      <Page width={720}>
        <ErrorState error="This project has no saved version to edit." title="Nothing to show" />
      </Page>
    );
  }
  return <Editor key={agent.id} agent={agent} version={version} setAgent={setAgent} />;
}

function Editor({ agent, version, setAgent }: { agent: Agent; version: VersionDetail; setAgent: (agent: Agent) => void }) {
  const { user } = useSession();
  const userId = user?.id ?? 'anonymous';
  const { tools: catalog } = useCapabilities();
  const { developer } = usePrefs();
  const toast = useToast();
  const narrow = useMediaQuery('(max-width: 899px)');

  // ── draft ──
  const base = useMemo<DraftBase>(() => ({ version: version.number, hash: version.spec_hash, spec: version.spec }), [version.number, version.spec_hash, version.spec]);
  const draft = usePipelineDraft(userId, agent.id, base);
  const spec = draft.spec;
  const graph = useMemo(() => deriveGraph(spec), [spec]);
  const issues = useMemo(() => validateSpec(spec, catalog), [spec, catalog]);
  const issueMap = useMemo(() => issuesByTarget(issues), [issues]);
  const { errors, warnings } = countIssues(issues);

  // ── layout (this device only) ──
  const localStore = useMemo(() => browserStore('local'), []);
  const storeKey = layoutKey(userId, agent.id);
  const [stored, setStored] = useState<Positions>(() => readPositions(localStore, storeKey));
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const auto = useMemo(() => autoLayout(spec, graph), [spec, graph]);
  const positions = useMemo(() => resolvePositions(graph, auto, stored), [graph, auto, stored]);
  const persist = useCallback((next: Positions) => writePositions(localStore, storeKey, next), [localStore, storeKey]);

  // ── view ──
  // Without a saved choice, phones start in the list: the canvas is hard to use at 390 px.
  const [mode, setModeState] = useState<Mode>(() => {
    const saved = readPref(MODE_KEY);
    if (saved === 'list' || saved === 'canvas') return saved;
    return typeof window !== 'undefined' && window.innerWidth < 768 ? 'list' : 'canvas';
  });
  const setMode = (next: Mode) => {
    setModeState(next);
    writePref(MODE_KEY, next);
  };
  const [view, setView] = useState<View>({ x: 40, y: 80, k: 1 });
  const canvasRef = useRef<HTMLDivElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const needsFit = useRef(true);
  const layoutRef = useRef({ graph, positions });
  layoutRef.current = { graph, positions };
  const fit = useCallback(() => {
    const { w, h } = size.current;
    if (w > 0 && h > 0) setView(fitView(graphBounds(layoutRef.current.graph, layoutRef.current.positions), w, h));
  }, []);
  const onResize = useCallback((next: { w: number; h: number }) => {
    size.current = next;
    if (needsFit.current && next.w > 0 && next.h > 0) {
      needsFit.current = false;
      // Open readable; "Fit" (F) still shows the whole graph however small.
      setView(openingView(graphBounds(layoutRef.current.graph, layoutRef.current.positions), next.w, next.h));
    }
  }, []);
  const zoomBy = useCallback((factor: number) => {
    const { w, h } = size.current;
    setView((v) => zoomAt(v, factor, { x: w / 2, y: h / 2 }));
  }, []);
  const [revealKey, setRevealKey] = useState<string | null>(null);
  useEffect(() => {
    if (!revealKey) return;
    setRevealKey(null);
    const node = graph.nodes.find((n) => n.key === revealKey);
    const p = positions[revealKey];
    if (!node || !p) return;
    const s = NODE_SIZE[node.kind];
    setView((v) => revealRect(v, { minX: p.x, minY: p.y, maxX: p.x + s.w, maxY: p.y + s.h }, size.current.w, size.current.h));
  }, [revealKey, graph, positions]);

  // ── panels and selection ──
  const [selection, setSelection] = useState<Selection>(null);
  const [libraryOpen, setLibraryOpen] = useState(() => {
    const pref = readPref(LIBRARY_KEY);
    return pref ? pref === 'open' : typeof window !== 'undefined' && window.innerWidth >= 1280;
  });
  const [sheet, setSheet] = useState<null | 'library' | 'inspector'>(null);
  const [validationOpen, setValidationOpen] = useState(false);
  const [message, setMessage] = useState({ text: '', n: 0, visible: false });
  const announce = useCallback((text: string) => setMessage((m) => ({ text, n: m.n + 1, visible: true })), []);
  useEffect(() => {
    if (!message.visible) return;
    const timer = setTimeout(() => setMessage((m) => ({ ...m, visible: false })), 4500);
    return () => clearTimeout(timer);
  }, [message.n, message.visible]);
  const inspectorRef = useRef<HTMLElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (!focusRequest) return;
    const id = requestAnimationFrame(() => {
      const panel = inspectorRef.current;
      const field = panel?.querySelector<HTMLElement>('.pl-panel-body input, .pl-panel-body textarea, .pl-panel-body select, .pl-panel-body button');
      (field ?? panel)?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [focusRequest]);

  // A selection that no longer exists (after undo, removal or rename) is dropped.
  useEffect(() => {
    if (selection?.type === 'node' && !graph.nodes.some((n) => n.key === selection.key)) setSelection(null);
    if (selection?.type === 'edge' && !graph.edges.some((e) => e.key === selection.key)) setSelection(null);
  }, [graph, selection]);

  const select = useCallback(
    (next: Selection) => {
      draft.seal();
      setSelection(next);
    },
    [draft],
  );

  const focusInspector = useCallback(() => {
    if (narrow || mode === 'list') setSheet(mode === 'list' ? null : 'inspector');
    setFocusRequest((n) => n + 1);
  }, [narrow, mode]);

  // ── edits ──
  const attempt = useCallback(
    (result: EditResult, success?: string) => {
      if (!result.ok) {
        announce(result.reason);
        return false;
      }
      draft.apply(result.spec);
      if (success) announce(success);
      return true;
    },
    [draft, announce],
  );

  const forgetPosition = (key: string) => {
    if (!(key in storedRef.current)) return;
    const next = { ...storedRef.current };
    delete next[key];
    setStored(next);
    persist(next);
  };

  const remove = (key: string) => {
    const name = nodeName(spec, catalog, key);
    if (attempt(removeNode(spec, key, catalog), `Removed ${name}. Undo with ${isApple ? '⌘' : 'Ctrl'} Z.`)) {
      setSelection(null);
      forgetPosition(key);
    }
  };

  const deleteSelection = () => {
    if (!selection) return;
    if (selection.type === 'node') return remove(selection.key);
    const edge = graph.edges.find((e) => e.key === selection.key);
    if (edge && attempt(disconnect(spec, edge), 'Connection removed.')) setSelection(null);
  };

  const rename = (kind: 'task' | 'agent' | 'tool', from: string, to: string) => {
    const result = renameId(spec, kind, from, to);
    if (!attempt(result, `Renamed ${from} to ${to}.`)) return false;
    const oldKey = renamedKey(kind, from);
    const newKey = renamedKey(kind, to);
    if (oldKey in storedRef.current) {
      const next = { ...storedRef.current, [newKey]: storedRef.current[oldKey] };
      delete next[oldKey];
      setStored(next);
      persist(next);
    }
    setSelection({ type: 'node', key: newKey });
    return true;
  };

  const selectedRef = selection?.type === 'node' ? parseNodeKey(selection.key) : null;
  const selectedTask = selectedRef?.kind === 'task' ? spec.tasks.find((t) => t.id === selectedRef.ref) : undefined;
  const selectedAgent = selectedRef?.kind === 'agent' ? spec.agents.find((a) => a.id === selectedRef.ref) : undefined;
  const targetAgent = selectedAgent ?? spec.agents.find((a) => a.id === selectedTask?.agent_id) ?? (spec.agents.length === 1 ? spec.agents[0] : undefined);
  const toolTargets = targetAgent ? [{ id: targetAgent.id, label: targetAgent.role || targetAgent.id }] : [];
  const lastTask = spec.tasks[spec.tasks.length - 1];
  const afterTask = selectedTask ?? lastTask;
  const stepAgent = targetAgent ?? spec.agents[0];
  const stepHint = afterTask
    ? `After step ${spec.tasks.indexOf(afterTask) + 1}${stepAgent ? `, by ${stepAgent.role || stepAgent.id}` : ''}`
    : 'Starts from the input';

  const added = (key: string, text: string) => {
    setSelection({ type: 'node', key });
    setRevealKey(key);
    announce(text);
    if (mode === 'canvas') focusInspector();
  };

  const onAddTask = () => {
    const result = addTask(spec, { after: afterTask?.id, agentId: stepAgent?.id });
    draft.apply(result.spec);
    added(`task:${result.id}`, `Added step ${result.spec.tasks.length}.`);
    setSheet(narrow && mode === 'canvas' ? 'inspector' : null);
  };
  const onAddAgent = () => {
    const result = addAgent(spec);
    draft.apply(result.spec);
    added(`agent:${result.id}`, 'Added an agent. Give it a role and assign steps to it.');
    setSheet(narrow && mode === 'canvas' ? 'inspector' : null);
  };
  const onAddTool = (tool: CatalogTool) => {
    const before = permissionsOf(spec);
    const result = addCatalogTool(spec, tool, catalog, toolTargets.map((t) => t.id));
    draft.apply(result.spec);
    const after = permissionsOf(result.spec);
    const grants = [
      !before.network && after.network ? 'it may now reach the internet' : '',
      !before.external_write && after.external_write ? 'it may now act outside this app (with approval)' : '',
    ].filter(Boolean);
    added(
      `tool:${result.id}`,
      `Added ${tool.title}${toolTargets.length ? ` to ${toolTargets[0].label}` : ' (no agent uses it yet)'}.${grants.length ? ` Because of this tool, ${grants.join(' and ')}.` : ''}`,
    );
    setSheet(narrow && mode === 'canvas' ? 'inspector' : null);
  };

  const onConnect = (from: string, to: string) => {
    const sentence = connectionSentence(spec, catalog, from, to);
    attempt(connect(spec, from, to), `${sentence}.`);
  };
  const previewConnect = (from: string, to: string) => {
    const problem = connectProblem(spec, from, to);
    return problem ? { ok: false, text: problem } : { ok: true, text: connectionSentence(spec, catalog, from, to) };
  };

  const onMove = (key: string, p: Point) => setStored((s) => ({ ...s, [key]: p }));
  const onMoveEnd = () => persist(storedRef.current);
  const onNudge = (key: string, dx: number, dy: number) => {
    const p = positions[key];
    if (!p) return;
    const next = { ...storedRef.current, [key]: { x: p.x + dx, y: p.y + dy } };
    setStored(next);
    persist(next);
    setRevealKey(key);
  };
  const resetLayout = () => {
    setStored({});
    persist({});
    needsFit.current = false;
    setTimeout(fit, 0);
    announce('Layout reset to the automatic arrangement.');
  };

  const onActivate = (key: string, via: 'click' | 'keyboard') => {
    setSelection({ type: 'node', key });
    if (via === 'keyboard') focusInspector();
    else if (narrow) setSheet('inspector');
  };

  const pickIssue = (issue: Issue) => {
    if (!issue.target) return;
    setSelection({ type: 'node', key: issue.target });
    setRevealKey(issue.target);
    if (narrow && mode === 'canvas') setSheet('inspector');
  };

  // ── saving ──
  const [saveOpen, setSaveOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [lastSave, setLastSave] = useState<SaveResult | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const dismiss = (id: string) => setDismissed((d) => new Set(d).add(id));
  const save = useAction(async (note: string, reviewedHash: string | null) => {
    const updated = await agentsApi.update(agent.id, { spec, note: note || 'Edited in Pipeline' });
    const stored = updated.current_version;
    const result: SaveResult = {
      version: updated.version ?? version.number,
      previous: version.number,
      storedHash: stored?.spec_hash ?? null,
      reviewedHash,
      unchanged: updated.version === version.number,
    };
    setSaveOpen(false);
    setLastSave(result);
    if (stored) draft.adopt({ version: stored.number, hash: stored.spec_hash, spec: stored.spec });
    setAgent(updated);
    toast(result.unchanged ? 'No changes: the server found it identical to the saved version' : `Saved as version ${result.version}`);
  });
  const blocked = errors > 0 || Boolean(draft.stale);
  const saveTitle = !draft.dirty
    ? 'No changes to save'
    : draft.stale
      ? 'Choose what to do with your draft first'
      : errors > 0
        ? `Fix ${errors} ${errors === 1 ? 'error' : 'errors'} first`
        : 'Review and save as a new version';

  // ── keyboard (page) ──
  const keyRef = useRef({ draft, fit, zoomBy, mode, sheet, selection });
  keyRef.current = { draft, fit, zoomBy, mode, sheet, selection };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const k = keyRef.current;
      if (isTyping(e.target)) return;
      // A modal (save review, command palette, confirmation) owns the keyboard.
      if (document.querySelector('[role="dialog"]')) return;
      if (hasMod(e) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          k.draft.undo();
        } else if ((key === 'z' && e.shiftKey) || key === 'y') {
          e.preventDefault();
          k.draft.redo();
        }
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Escape') {
        if (k.sheet) setSheet(null);
        else if (k.selection) setSelection(null);
        return;
      }
      if (k.mode !== 'canvas') return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        k.fit();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        k.zoomBy(ZOOM_STEP);
      } else if (e.key === '-' || e.key === '_' || e.key === '−') {
        e.preventDefault();
        k.zoomBy(1 / ZOOM_STEP);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ctx: PipelineContextValue = {
    spec,
    graph,
    catalog,
    developer,
    projectId: agent.id,
    runnable: spec.framework === 'langgraph',
    issues: issueMap,
    apply: draft.apply,
    attempt,
    seal: draft.seal,
    select,
    remove,
    rename,
    announce,
  };

  const libraryProps = {
    spec,
    catalog,
    toolTargets,
    stepHint,
    onAddTask,
    onAddAgent,
    onAddTool,
  };
  const showLibrary = () => {
    if (narrow) setSheet('library');
    else {
      setLibraryOpen(true);
      writePref(LIBRARY_KEY, 'open');
    }
  };

  return (
    <PipelineContext.Provider value={ctx}>
      <div className="pl-editor">
        <h1 className="ag-sr-only">Pipeline · {agent.name}</h1>
        <div className="pl-toolbar" role="toolbar" aria-label="Pipeline">
          <Segmented<Mode>
            label="View"
            value={mode}
            onChange={setMode}
            options={[
              { id: 'canvas', label: <><Icon name="flow" size={13} /> Canvas</>, title: 'Graph canvas' },
              { id: 'list', label: <><Icon name="list" size={13} /> List</>, title: 'Ordered list (keyboard and screen-reader friendly)' },
            ]}
          />
          <div className="pl-toolbar-group">
            <Button size="sm" variant="quiet" iconOnly onClick={draft.undo} disabled={!draft.canUndo} aria-label="Undo" title={`Undo (${isApple ? '⌘' : 'Ctrl'} Z)`}>
              <Icon name="undo" size={14} />
            </Button>
            <Button size="sm" variant="quiet" iconOnly onClick={draft.redo} disabled={!draft.canRedo} aria-label="Redo" title={`Redo (${isApple ? '⌘ ⇧' : 'Ctrl Shift'} Z)`}>
              <Icon name="redo" size={14} />
            </Button>
          </div>
          {narrow && (
            <div className="pl-toolbar-group">
              <Button size="sm" variant="ghost" onClick={() => setSheet(sheet === 'library' ? null : 'library')} aria-expanded={sheet === 'library'}>
                <Icon name="plus" size={13} /> Add
              </Button>
              {mode === 'canvas' && (
                <Button size="sm" variant="ghost" onClick={() => setSheet(sheet === 'inspector' ? null : 'inspector')} aria-expanded={sheet === 'inspector'}>
                  <Icon name="edit" size={13} /> Inspect
                </Button>
              )}
            </div>
          )}
          {mode === 'canvas' && (
            <Button size="sm" variant="quiet" onClick={resetLayout} disabled={Object.keys(stored).length === 0} title="Forget moved positions and arrange automatically">
              <Icon name="layers" size={13} /> <span className="ag-hide-mobile">Auto layout</span>
            </Button>
          )}
          <div className="ag-grow" />
          <div className="pl-toolbar-status" aria-live="polite">
            {draft.dirty ? <Pill variant="warn">Unsaved draft</Pill> : <Pill variant="ok">Saved</Pill>}
            <span className="ag-small ag-truncate">
              {draft.dirty ? `based on version ${version.number}` : `version ${version.number}`}
              {developer && <span className="ag-mono" title={version.spec_hash}> · {shortHash(version.spec_hash)}</span>}
            </span>
          </div>
          {developer && (
            <Button size="sm" variant="quiet" onClick={() => setDiffOpen(true)} disabled={!draft.dirty} title="Compare the draft with the saved version">
              <Icon name="code" size={13} /> <span className="ag-hide-mobile">Changes</span>
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setDiscardOpen(true)} disabled={!draft.dirty}>
            Discard
          </Button>
          <Button size="sm" variant="primary" onClick={() => { save.clearError(); setSaveOpen(true); }} disabled={!draft.dirty || blocked} title={saveTitle}>
            <Icon name="check" size={13} /> Review &amp; save
          </Button>
        </div>

        {(draft.stale || (lastSave && !draft.dirty) || (draft.restored && draft.dirty && !dismissed.has('restored')) || (!agent.runnable && !dismissed.has('export'))) && (
          <div className="pl-notices">
            {draft.stale && (
              <Notice
                tone="warn"
                title="This project changed since you started this draft"
                action={
                  <span className="ag-row" style={{ flexWrap: 'wrap' }}>
                    <Button size="sm" variant="ghost" onClick={draft.discard}>Discard my draft</Button>
                    <Button size="sm" variant="ghost" onClick={draft.keep}>Keep my draft</Button>
                  </span>
                }
              >
                Your unsaved draft was based on version {draft.stale.draftVersion ?? '?'}; the project is now at version {version.number}. Saving your draft
                would replace that version&rsquo;s changes in a new version (nothing is deleted).
              </Notice>
            )}
            {draft.restored && draft.dirty && !draft.stale && !dismissed.has('restored') && (
              <Notice tone="info" action={<Button size="sm" variant="quiet" onClick={() => dismiss('restored')} aria-label="Dismiss"><Icon name="x" size={12} /></Button>}>
                Restored your unsaved draft from this browser tab. Save it as a new version or discard it.
              </Notice>
            )}
            {lastSave && !draft.dirty && (
              <Notice
                tone={lastSave.unchanged || !lastSave.reviewedHash || lastSave.reviewedHash === lastSave.storedHash ? 'ok' : 'warn'}
                title={lastSave.unchanged ? `No changes: still version ${lastSave.version}` : `Saved as version ${lastSave.version}`}
                action={<Button size="sm" variant="quiet" onClick={() => setLastSave(null)} aria-label="Dismiss"><Icon name="x" size={12} /></Button>}
              >
                <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span>Stored hash</span> <HashText hash={lastSave.storedHash} developer={developer} />
                </div>
                <div>
                  {lastSave.unchanged
                    ? 'The server found the draft identical to the saved version, so no new version was created.'
                    : !lastSave.reviewedHash
                      ? 'This browser could not compute the reviewed hash, so it was not compared.'
                      : lastSave.reviewedHash === lastSave.storedHash
                        ? 'It matches the draft you reviewed.'
                        : `It differs from the draft you reviewed (${shortHash(lastSave.reviewedHash)}): the server normalised the specification. Check the version before using it.`}
                </div>
                {!lastSave.unchanged && (
                  <div className="ag-row" style={{ gap: 12, marginTop: 4, flexWrap: 'wrap' }}>
                    <Link className="ag-link" to={projectPath(agent.id, 'files')}>Generated files</Link>
                    <Link className="ag-link" to={projectPath(agent.id, 'versions')}>Versions</Link>
                  </div>
                )}
              </Notice>
            )}
            {!agent.runnable && !dismissed.has('export') && (
              <Notice tone="info" action={<Button size="sm" variant="quiet" onClick={() => dismiss('export')} aria-label="Dismiss"><Icon name="x" size={12} /></Button>}>
                This is a <span className="ag-mono">{spec.framework}</span> project: new versions can be exported, but this server runs only LangGraph agents.
              </Notice>
            )}
          </div>
        )}

        <div className={`pl-body pl-mode-${mode}`} data-library={libraryOpen ? 'open' : 'collapsed'}>
          {!narrow && (
            <Library
              {...libraryProps}
              collapsed={!libraryOpen}
              onToggle={() => {
                setLibraryOpen(!libraryOpen);
                writePref(LIBRARY_KEY, libraryOpen ? 'collapsed' : 'open');
              }}
            />
          )}
          <div className="pl-main">
            {mode === 'canvas' ? (
              <Canvas
                spec={spec}
                catalog={catalog}
                graph={graph}
                positions={positions}
                issues={issueMap}
                selection={selection}
                developer={developer}
                view={view}
                setView={setView}
                containerRef={canvasRef}
                onResize={onResize}
                onSelect={select}
                onMove={onMove}
                onMoveEnd={onMoveEnd}
                onNudge={onNudge}
                onConnect={onConnect}
                previewConnect={previewConnect}
                onActivate={onActivate}
                onDelete={deleteSelection}
                onZoom={zoomBy}
                onFit={fit}
              />
            ) : (
              <ListView selection={selection} onAddTask={onAddTask} onAddAgent={onAddAgent} onShowLibrary={showLibrary} />
            )}
            <ValidationPanel issues={issues} open={validationOpen} onToggle={() => setValidationOpen(!validationOpen)} onPick={pickIssue} />
          </div>
          {!narrow && mode === 'canvas' && <Inspector ref={inspectorRef} selection={selection} />}
        </div>

        {narrow && sheet === 'library' && <Library {...libraryProps} collapsed={false} onToggle={() => setSheet(null)} sheet onClose={() => setSheet(null)} />}
        {narrow && sheet === 'inspector' && mode === 'canvas' && <Inspector ref={inspectorRef} selection={selection} sheet onClose={() => setSheet(null)} />}

        {/* Stays mounted so screen readers announce changes; the trailing space alternates so a repeated message is read again. */}
        <div className="ag-sr-only" role="status" aria-live="polite">
          {message.text ? `${message.text}${message.n % 2 ? '\u00a0' : ''}` : ''}
        </div>
        {message.visible && message.text && (
          <div className="pl-toast" aria-hidden="true" key={`t${message.n}`}>
            {message.text}
          </div>
        )}

        {saveOpen && (
          <SaveDialog
            base={version}
            draft={spec}
            developer={developer}
            warnings={warnings}
            busy={save.busy}
            error={save.error}
            onSave={(note, reviewedHash) => void save.run(note, reviewedHash)}
            onClose={() => setSaveOpen(false)}
          />
        )}
        {discardOpen && (
          <ConfirmDialog title="Discard your changes?" confirmLabel="Discard" danger onConfirm={() => { draft.discard(); setSelection(null); }} onClose={() => setDiscardOpen(false)}>
            The draft goes back to version {version.number}. Your undo history is cleared.
          </ConfirmDialog>
        )}
        {diffOpen && (
          <Dialog title={`Changes since version ${version.number}`} onClose={() => setDiffOpen(false)} width={860}>
            <SpecDiff before={version.spec} after={spec} />
          </Dialog>
        )}
      </div>
    </PipelineContext.Provider>
  );
}
