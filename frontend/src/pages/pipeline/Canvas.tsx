// The interactive graph: HTML nodes over SVG edges inside one pan/zoom transform.
//
// Pointer: drag the background (or scroll) to pan, Ctrl/⌘ + wheel or pinch to zoom, drag a
// node to move it, drag from a node's handle to connect it, click to select.
// Keyboard: Tab moves between nodes, Enter edits the focused node, arrow keys move it,
// Delete removes the selection. Everything here is also possible from the inspector and
// the List view, which need no pointer.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { CatalogTool, Spec } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { stepNumbers } from '@/lib/graph/derive';
import { edgeGeometry, graphBounds, NODE_SIZE } from '@/lib/graph/layout';
import type { Graph, GraphEdge, GraphNode, Point, Positions, Selection } from '@/lib/graph/types';
import type { Issue } from '@/lib/graph/validate';
import { toWorld, zoomAt, type View } from '@/lib/graph/viewport';
import { catalogFor, EDGE_LABEL, KIND_ICON, nodeText } from './labels';

export interface ConnectPreview {
  ok: boolean;
  text: string;
}

interface CanvasProps {
  spec: Spec;
  catalog: CatalogTool[];
  graph: Graph;
  positions: Positions;
  issues: Map<string, Issue[]>;
  selection: Selection;
  developer: boolean;
  view: View;
  setView: (update: (view: View) => View) => void;
  containerRef: RefObject<HTMLDivElement>;
  onResize: (size: { w: number; h: number }) => void;
  onSelect: (selection: Selection) => void;
  onMove: (key: string, p: Point) => void;
  onMoveEnd: () => void;
  onNudge: (key: string, dx: number, dy: number) => void;
  onConnect: (from: string, to: string) => void;
  previewConnect: (from: string, to: string) => ConnectPreview;
  onActivate: (key: string, via: 'click' | 'keyboard') => void;
  onDelete: () => void;
  onZoom: (factor: number) => void;
  onFit: () => void;
}

type Gesture =
  | { type: 'pan'; id: number; start: Point; view: View; moved: boolean }
  | { type: 'drag'; id: number; key: string; start: Point; origin: Point; moved: boolean }
  | { type: 'connect'; id: number; from: string }
  | { type: 'pinch'; distance: number; view: View; center: Point };

interface Link {
  from: string;
  to: Point;
  screen: Point;
  target: string | null;
  preview: ConnectPreview | null;
}

const CONNECTABLE = new Set(['task', 'agent', 'tool']);
const MOVE_THRESHOLD = 3;
const EDGE_PAD = 400;

export function Canvas(props: CanvasProps) {
  const { spec, catalog, graph, positions, issues, selection, developer, view, setView, containerRef } = props;
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const [link, setLink] = useState<Link | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  // Report the canvas size (for fitting) whenever it changes.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const report = () => propsRef.current.onResize({ w: el.clientWidth, h: el.clientHeight });
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  // Wheel: scroll pans, Ctrl/⌘ + wheel (and trackpad pinch) zooms. Needs a non-passive listener.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.002));
        propsRef.current.setView((v) => zoomAt(v, factor, { x: e.clientX - rect.left, y: e.clientY - rect.top }));
      } else {
        const scale = e.deltaMode === 1 ? 16 : 1;
        const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * scale;
        const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * scale;
        propsRef.current.setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [containerRef]);

  const local = (e: { clientX: number; clientY: number }): Point => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const startPinch = () => {
    const [a, b] = [...pointers.current.values()];
    gesture.current = {
      type: 'pinch',
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      view,
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    };
    setLink(null);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    const target = e.target as Element;
    if (target.closest('.pl-canvas-controls')) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2) {
      startPinch();
      return;
    }
    const port = target.closest<HTMLElement>('[data-port]');
    const nodeEl = target.closest<HTMLElement>('[data-node-key]');
    const edgeEl = target.closest<Element>('[data-edge-key]');
    containerRef.current?.setPointerCapture(e.pointerId);
    if (port && e.button === 0) {
      e.preventDefault();
      const from = port.dataset.port!;
      props.onSelect({ type: 'node', key: from });
      gesture.current = { type: 'connect', id: e.pointerId, from };
      setLink({ from, to: toWorld(view, p), screen: p, target: null, preview: null });
      return;
    }
    if (nodeEl && e.button === 0) {
      const key = nodeEl.dataset.nodeKey!;
      props.onSelect({ type: 'node', key });
      gesture.current = { type: 'drag', id: e.pointerId, key, start: p, origin: positions[key] ?? { x: 0, y: 0 }, moved: false };
      return;
    }
    if (edgeEl && e.button === 0) {
      props.onSelect({ type: 'edge', key: edgeEl.getAttribute('data-edge-key')! });
      containerRef.current?.focus({ preventScroll: true });
      gesture.current = null;
      return;
    }
    gesture.current = { type: 'pan', id: e.pointerId, start: p, view, moved: false };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (!g) return;
    if (g.type === 'pinch') {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const base = { ...g.view, x: g.view.x + (center.x - g.center.x), y: g.view.y + (center.y - g.center.y) };
      setView(() => zoomAt(base, distance / g.distance, center));
      return;
    }
    if (e.pointerId !== g.id) return;
    if (g.type === 'pan') {
      const dx = p.x - g.start.x;
      const dy = p.y - g.start.y;
      if (!g.moved && Math.hypot(dx, dy) < MOVE_THRESHOLD) return;
      g.moved = true;
      setView(() => ({ ...g.view, x: g.view.x + dx, y: g.view.y + dy }));
    } else if (g.type === 'drag') {
      const dx = (p.x - g.start.x) / view.k;
      const dy = (p.y - g.start.y) / view.k;
      if (!g.moved && Math.hypot(dx * view.k, dy * view.k) < MOVE_THRESHOLD) return;
      g.moved = true;
      props.onMove(g.key, { x: Math.round(g.origin.x + dx), y: Math.round(g.origin.y + dy) });
    } else if (g.type === 'connect') {
      const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node-key]');
      const target = hit?.dataset.nodeKey ?? null;
      const preview = target && target !== g.from ? props.previewConnect(g.from, target) : null;
      setLink({ from: g.from, to: toWorld(view, p), screen: p, target: target !== g.from ? target : null, preview });
    }
  };

  const finish = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.type === 'pinch') {
      if (pointers.current.size < 2) gesture.current = null;
      return;
    }
    if (e.pointerId !== g.id) return;
    gesture.current = null;
    try {
      containerRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    if (g.type === 'pan') {
      if (!g.moved && !cancelled) {
        props.onSelect(null);
        containerRef.current?.focus({ preventScroll: true });
      }
    } else if (g.type === 'drag') {
      if (g.moved) props.onMoveEnd();
      else if (!cancelled) props.onActivate(g.key, 'click');
    } else if (g.type === 'connect') {
      const current = link;
      setLink(null);
      if (!cancelled && current?.target) props.onConnect(g.from, current.target);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const nodeKey = (e.target as HTMLElement).dataset?.nodeKey;
    if (e.key === 'Enter' && nodeKey) {
      e.preventDefault();
      props.onActivate(nodeKey, 'keyboard');
      return;
    }
    if (e.key === ' ' && nodeKey) {
      e.preventDefault();
      props.onSelect({ type: 'node', key: nodeKey });
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
      e.preventDefault();
      props.onDelete();
      containerRef.current?.focus({ preventScroll: true });
      return;
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const move = arrows[e.key];
    const key = nodeKey ?? (selection?.type === 'node' ? selection.key : null);
    if (move && key) {
      e.preventDefault();
      const step = e.shiftKey ? 40 : 8;
      props.onNudge(key, move[0] * step, move[1] * step);
    }
  };

  const steps = stepNumbers(spec);
  const selectedNode = selection?.type === 'node' ? selection.key : null;
  const selectedEdge = selection?.type === 'edge' ? selection.key : null;
  const bounds = graphBounds(graph, positions) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const box = {
    x: bounds.minX - EDGE_PAD,
    y: bounds.minY - EDGE_PAD,
    w: bounds.maxX - bounds.minX + EDGE_PAD * 2,
    h: bounds.maxY - bounds.minY + EDGE_PAD * 2,
  };
  const byKey = new Map(graph.nodes.map((n) => [n.key, n]));
  const geometry = (edge: GraphEdge) => {
    const a = byKey.get(edge.from);
    const b = byKey.get(edge.to);
    if (!a || !b || !positions[a.key] || !positions[b.key]) return null;
    return edgeGeometry(edge, { p: positions[a.key], s: NODE_SIZE[a.kind] }, { p: positions[b.key], s: NODE_SIZE[b.kind] });
  };
  const linkStart = link ? positions[link.from] : null;
  const linkFromNode = link ? byKey.get(link.from) : null;

  return (
    <div
      ref={containerRef}
      className="pl-canvas ag-grid-bg"
      tabIndex={0}
      role="region"
      aria-label="Pipeline graph"
      aria-describedby="pl-canvas-help"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onKeyDown={onKeyDown}
      data-connecting={link ? 'true' : undefined}
    >
      <p id="pl-canvas-help" className="ag-sr-only">
        Press Tab to move between nodes, Enter to edit the focused node, arrow keys to move it and Delete to remove it. The
        List view offers the same editing without the canvas.
      </p>
      <div className="pl-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="pl-edges" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} aria-hidden="true">
          <defs>
            <marker id="pl-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" className="pl-arrow" />
            </marker>
            <marker id="pl-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" className="pl-arrow pl-arrow-on" />
            </marker>
          </defs>
          {graph.edges.map((edge) => {
            const geo = geometry(edge);
            if (!geo) return null;
            const on = edge.key === selectedEdge || edge.from === selectedNode || edge.to === selectedNode;
            return (
              <g key={edge.key} className={`pl-edge-group pl-edge-${edge.kind}${on ? ' is-on' : ''}${edge.key === selectedEdge ? ' is-selected' : ''}`}>
                <path d={geo.d} className="pl-edge" markerEnd={on ? 'url(#pl-arrow-on)' : 'url(#pl-arrow)'} />
                <path d={geo.d} className="pl-edge-hit" data-edge-key={edge.key} />
              </g>
            );
          })}
          {link && linkStart && linkFromNode && (
            <path
              className={`pl-link${link.preview ? (link.preview.ok ? ' is-ok' : ' is-bad') : ''}`}
              d={`M ${linkStart.x + NODE_SIZE[linkFromNode.kind].w} ${linkStart.y + NODE_SIZE[linkFromNode.kind].h / 2} L ${link.to.x} ${link.to.y}`}
            />
          )}
        </svg>
        {graph.edges.map((edge) => {
          const on = edge.key === selectedEdge || edge.from === selectedNode || edge.to === selectedNode;
          if (!on) return null;
          const geo = geometry(edge);
          if (!geo) return null;
          return (
            <span key={edge.key} className="pl-edge-label" style={{ left: geo.mid.x, top: geo.mid.y }} aria-hidden="true">
              {EDGE_LABEL[edge.kind]}
            </span>
          );
        })}
        {graph.nodes.map((node) => (
          <NodeView
            key={node.key}
            node={node}
            spec={spec}
            catalog={catalog}
            position={positions[node.key]}
            issues={issues.get(node.key) ?? []}
            selected={node.key === selectedNode}
            developer={developer}
            steps={steps}
            target={link?.target === node.key ? (link.preview?.ok ? 'ok' : 'bad') : null}
            onFocus={() => {
              if (gesture.current?.type !== 'drag') props.onSelect({ type: 'node', key: node.key });
            }}
          />
        ))}
      </div>
      {link && (
        <div className="pl-link-hint" style={{ left: link.screen.x + 14, top: link.screen.y + 14 }} role="status">
          {link.preview ? link.preview.text : 'Release on a step, agent or tool to connect'}
        </div>
      )}
      <div className="pl-canvas-controls" role="group" aria-label="Zoom">
        <button type="button" className="ag-btn ag-btn-ghost ag-btn-sm ag-btn-icon" onClick={() => props.onZoom(1 / 1.2)} aria-label="Zoom out" title="Zoom out (−)">
          <Icon name="zoom-out" size={14} />
        </button>
        <span className="pl-zoom ag-num" aria-live="polite">{Math.round(view.k * 100)}%</span>
        <button type="button" className="ag-btn ag-btn-ghost ag-btn-sm ag-btn-icon" onClick={() => props.onZoom(1.2)} aria-label="Zoom in" title="Zoom in (+)">
          <Icon name="zoom-in" size={14} />
        </button>
        <button type="button" className="ag-btn ag-btn-ghost ag-btn-sm ag-btn-icon" onClick={props.onFit} aria-label="Fit to screen" title="Fit to screen (F)">
          <Icon name="maximize" size={14} />
        </button>
      </div>
    </div>
  );
}

function NodeView({
  node,
  spec,
  catalog,
  position,
  issues,
  selected,
  developer,
  steps,
  target,
  onFocus,
}: {
  node: GraphNode;
  spec: Spec;
  catalog: CatalogTool[];
  position: Point | undefined;
  issues: Issue[];
  selected: boolean;
  developer: boolean;
  steps: Map<string, number>;
  target: 'ok' | 'bad' | null;
  onFocus: () => void;
}) {
  if (!position) return null;
  const size = NODE_SIZE[node.kind];
  const text = nodeText(spec, catalog, node, steps);
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.length - errors;
  const entry = node.kind === 'tool' ? catalogFor(spec, catalog, node.ref) : undefined;
  const asks = node.kind === 'tool' && (entry?.requires_approval || (spec.permissions?.require_approval ?? []).includes(node.ref));
  const override = node.kind === 'agent' ? spec.agents.find((a) => a.id === node.ref)?.llm_override : null;
  const problems = [errors ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : '', warnings ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : '']
    .filter(Boolean)
    .join(', ');
  const classes = ['pl-node', `pl-node-${node.kind}`];
  if (node.missing) classes.push('is-missing');
  if (target) classes.push(`is-target-${target}`);
  return (
    <div
      className={classes.join(' ')}
      data-node-key={node.key}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${text.kind}: ${text.title}. ${text.detail}.${problems ? ` ${problems}.` : ''}`}
      onFocus={onFocus}
      style={{ left: position.x, top: position.y, width: size.w, height: size.h }}
    >
      <div className="pl-node-head">
        <Icon name={KIND_ICON[node.kind]} size={12} />
        <span className="pl-node-kind ag-truncate">{text.kind}</span>
        {developer && node.ref && <span className="pl-node-id ag-mono ag-truncate">{node.ref}</span>}
        {(errors > 0 || warnings > 0) && (
          <span className={`pl-node-badge ${errors ? 'is-err' : 'is-warn'}`} aria-hidden="true">
            {errors || warnings}
          </span>
        )}
      </div>
      <div className={`pl-node-title${node.kind === 'task' ? ' is-clamped' : ' ag-truncate'}`}>{text.title}</div>
      <div className="pl-node-detail ag-truncate">
          {node.kind === 'tool' && entry ? (
            <span className="pl-flags">
              {entry.network && <span title="Reaches the internet"><Icon name="globe" size={11} /></span>}
              {entry.writes && <span title="Acts outside this app"><Icon name="send" size={11} /></span>}
              {asks && <span title="Asks before running"><Icon name="lock" size={11} /></span>}
              {entry.needs_knowledge && <span title="Reads your documents"><Icon name="book" size={11} /></span>}
              <span className="ag-truncate">{text.detail}</span>
            </span>
          ) : (
            <>
              {text.detail}
              {override ? ' · own model' : ''}
            </>
          )}
      </div>
      {CONNECTABLE.has(node.kind) && !node.missing && <span className="pl-port" data-port={node.key} aria-hidden="true" title="Drag to connect" />}
    </div>
  );
}
