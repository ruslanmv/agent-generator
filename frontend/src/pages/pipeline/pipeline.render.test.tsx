// Render smoke tests for the Pipeline editor's parts (static server rendering: no browser,
// no effects, no pointer events). They check that every panel renders for each kind of
// selection and shows the expected controls. Interaction is covered by the lib/graph tests.

import { createRef, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Spec, VersionDetail } from '@/api/types';
import { deriveGraph, edgeKey } from '@/lib/graph/derive';
import { addCatalogTool } from '@/lib/graph/edit';
import { TEST_CATALOG, testSpec } from '@/lib/graph/graph.testkit';
import { autoLayout } from '@/lib/graph/layout';
import type { Selection } from '@/lib/graph/types';
import { issuesByTarget, validateSpec } from '@/lib/graph/validate';
import { Canvas } from './Canvas';
import { PipelineContext, type PipelineContextValue } from './context';
import { Inspector } from './Inspector';
import { ListView } from './ListView';
import { SaveDialog } from './SaveDialog';
import { ValidationPanel } from './ValidationPanel';

const noop = () => {};

// Server rendering warns that layout effects do not run; that is expected here.
const realError = console.error;
beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation((message: unknown, ...rest: unknown[]) => {
    if (String(message).includes('useLayoutEffect does nothing on the server')) return;
    realError(message, ...rest);
  });
});
afterAll(() => vi.restoreAllMocks());

function context(spec: Spec, extra: Partial<PipelineContextValue> = {}): PipelineContextValue {
  return {
    spec,
    graph: deriveGraph(spec),
    catalog: TEST_CATALOG,
    developer: false,
    projectId: 'p1',
    runnable: spec.framework === 'langgraph',
    issues: issuesByTarget(validateSpec(spec, TEST_CATALOG)),
    apply: noop,
    attempt: () => true,
    seal: noop,
    select: noop,
    remove: noop,
    rename: () => true,
    announce: noop,
    ...extra,
  };
}

function render(node: ReactNode, value: PipelineContextValue): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <PipelineContext.Provider value={value}>{node}</PipelineContext.Provider>
    </MemoryRouter>,
  );
}

function canvas(spec: Spec, selection: Selection = null, developer = false): string {
  const graph = deriveGraph(spec);
  const value = context(spec, { developer });
  return render(
    <Canvas
      spec={spec}
      catalog={TEST_CATALOG}
      graph={graph}
      positions={autoLayout(spec, graph)}
      issues={value.issues}
      selection={selection}
      developer={developer}
      view={{ x: 0, y: 0, k: 1 }}
      setView={noop}
      containerRef={createRef<HTMLDivElement>()}
      onResize={noop}
      onSelect={noop}
      onMove={noop}
      onMoveEnd={noop}
      onNudge={noop}
      onConnect={noop}
      previewConnect={() => ({ ok: true, text: '' })}
      onActivate={noop}
      onDelete={noop}
      onZoom={noop}
      onFit={noop}
    />,
    value,
  );
}

const count = (html: string, needle: string) => html.split(needle).length - 1;
const inspector = (spec: Spec, selection: Selection, extra: Partial<PipelineContextValue> = {}) =>
  render(<Inspector selection={selection} />, context(spec, extra));

describe('Pipeline canvas', () => {
  it('renders one focusable node per graph node and one hit target per edge', () => {
    const spec = testSpec();
    const graph = deriveGraph(spec);
    const html = canvas(spec);
    expect(count(html, 'data-node-key=')).toBe(graph.nodes.length);
    expect(count(html, 'data-edge-key=')).toBe(graph.edges.length);
    expect(count(html, 'tabindex="0"')).toBe(graph.nodes.length + 1); // nodes + the canvas
    expect(html).toContain('aria-label="Step 1: Research the topic. by Researcher."');
    expect(html).toContain('100%');
    // ports only on steps, agents and tools
    expect(count(html, 'data-port=')).toBe(spec.tasks.length + spec.agents.length + (spec.tools ?? []).length);
  });

  it('labels the connections of the selected node and marks it pressed', () => {
    const html = canvas(testSpec(), { type: 'node', key: 'task:write' });
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('pl-edge-label');
    expect(html).toContain('>then<');
  });

  it('shows ids in Developer mode and missing references with error badges', () => {
    expect(canvas(testSpec(), null, true)).toContain('pl-node-id');
    const broken = testSpec();
    broken.tasks[1] = { ...broken.tasks[1], agent_id: 'ghost' };
    const html = canvas(broken);
    expect(html).toContain('is-missing');
    expect(html).toContain('pl-node-badge is-err');
    expect(html).toContain('Missing agent: ghost');
  });
});

describe('Pipeline inspector', () => {
  it('shows project settings when nothing is selected', () => {
    const html = inspector(testSpec(), null);
    expect(html).toContain('Instructions');
    expect(html).toContain('Model turns per step');
    expect(html).toContain('Answer from my documents');
    expect(html).toContain('Reach public websites.');
  });

  it('edits a step: text, agent and prerequisites without loops', () => {
    const html = inspector(testSpec(), { type: 'node', key: 'task:research' });
    expect(html).toContain('What this step does');
    expect(html).toContain('Performed by');
    expect(html).toContain('Waits for');
    expect(html).toContain('would loop'); // research cannot wait for its dependents
    expect(html).toContain('Remove step');
  });

  it('edits an agent and explains a model override the runtime ignores', () => {
    const spec = testSpec();
    spec.agents[1] = { ...spec.agents[1], llm_override: 'other-model' };
    const html = inspector(spec, { type: 'node', key: 'agent:writer' });
    expect(html).toContain('Tools it may use');
    expect(html).toContain('Steps it performs');
    expect(html).toContain('Own model setting');
    expect(html).toContain('no effect here');
    expect(html).toContain('It performs 2 steps'); // removal refused with a reason
  });

  it('locks approval on for tools the catalogue marks as sensitive', () => {
    const webhook = TEST_CATALOG.find((t) => t.name === 'send_webhook')!;
    const { spec, id } = addCatalogTool(testSpec(), webhook, TEST_CATALOG, ['writer']);
    const html = inspector(spec, { type: 'node', key: `tool:${id}` });
    expect(html).toContain('Always on');
    expect(html).toMatch(/role="switch" aria-checked="true" aria-label="Ask before running" disabled=""/);
    expect(html).toContain('url_env');
  });

  it('edits the model and links to the connection settings', () => {
    const html = inspector(testSpec(), { type: 'node', key: 'model' });
    expect(html).toContain('Max tokens per reply');
    expect(html).toContain('href="/projects/p1/settings"');
  });

  it('describes connections and which ones can be removed', () => {
    const spec = testSpec();
    const dep = inspector(spec, { type: 'edge', key: edgeKey('depends', 'task:research', 'task:write') });
    expect(dep).toContain('waits for');
    expect(dep).toContain('Remove connection');
    const start = inspector(spec, { type: 'edge', key: edgeKey('start', 'input', 'task:research') });
    expect(start).toContain('automatic');
    expect(start).not.toContain('Remove connection');
  });

  it('offers a fix for a missing agent', () => {
    const spec = testSpec();
    spec.tasks[1] = { ...spec.tasks[1], agent_id: 'ghost' };
    const html = inspector(spec, { type: 'node', key: 'agent:ghost' });
    expect(html).toContain('Assign these steps to');
  });

  it('lets Developer mode rename ids', () => {
    const html = inspector(testSpec(), { type: 'node', key: 'task:write' }, { developer: true });
    expect(html).toContain('Rename');
    expect(html).toContain('depends_on');
  });
});

describe('Pipeline list view and validation', () => {
  it('lists every step in order with the same editors', () => {
    const spec = testSpec();
    const html = render(<ListView selection={null} onAddTask={noop} onAddAgent={noop} onShowLibrary={noop} />, context(spec));
    expect(html).toContain('Steps, in order');
    expect(count(html, '<details')).toBe(spec.tasks.length + spec.agents.length + (spec.tools ?? []).length + 2);
    expect(html.indexOf('Research the topic')).toBeLessThan(html.indexOf('Write the report'));
    expect(html).toContain('waits for step 1');
    expect(html).toContain('Move earlier');
  });

  it('summarises problems and lists them when open', () => {
    const spec = testSpec();
    spec.tasks[0] = { ...spec.tasks[0], depends_on: ['review'] };
    const issues = validateSpec(spec, TEST_CATALOG);
    const open = renderToStaticMarkup(<ValidationPanel issues={issues} open onToggle={noop} onPick={noop} />);
    expect(open).toContain('1 error');
    expect(count(open, 'class="pl-issue ')).toBe(issues.length);
    const closed = renderToStaticMarkup(<ValidationPanel issues={[]} open={false} onToggle={noop} onPick={noop} />);
    expect(closed).toContain('No problems found');
  });
});

describe('Pipeline save dialog', () => {
  it('shows both hashes and, in Developer mode, the canonical diff', () => {
    const before = testSpec();
    const base = { number: 3, spec_hash: 'sha256:' + 'a'.repeat(64), spec: before } as unknown as VersionDetail;
    const after = { ...before, description: 'Changed' };
    const html = renderToStaticMarkup(
      <SaveDialog base={base} draft={after} developer warnings={1} busy={false} error={null} onSave={noop} onClose={noop} />,
    );
    expect(html).toContain('Saved version 3');
    expect(html).toContain('sha256:' + 'a'.repeat(64));
    expect(html).toContain('Draft you are reviewing');
    expect(html).toContain('1 warning');
    expect(html).toContain('Specification changes');
    expect(html).toContain('+ ');
  });
});
