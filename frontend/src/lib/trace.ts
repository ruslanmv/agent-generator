// Reading a run's events: the trace tree, the console lines, task status and tool usage.
//
// Pure functions over the events exactly as the server stored them. Nothing is invented:
// times are the server's event timestamps (recorded in small batches, so step times are
// approximate to a fraction of a second), and anything not in the events is left out.

import type { CatalogTool, Citation, Run, RunEvent } from '@/api/types';
import { str, type EventData } from './run-events';

// ── times ────────────────────────────────────────────────────────────

export function eventTime(at: string): number | null {
  if (!at) return null;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at}Z`;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

/** "+1.234 s" from the first event, or "" when either time is missing. */
export function offsetLabel(at: string, origin: number | null): string {
  const t = eventTime(at);
  if (t === null || origin === null) return '';
  const seconds = Math.max(0, t - origin) / 1000;
  return `+${seconds.toFixed(seconds < 10 ? 3 : 1)} s`;
}

export function firstEventTime(events: RunEvent[]): number | null {
  for (const event of events) {
    const t = eventTime(event.at);
    if (t !== null) return t;
  }
  return null;
}

// ── task status ──────────────────────────────────────────────────────

export type StepStatus = 'pending' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled';

export interface TaskState {
  status: StepStatus;
  startedAt: string | null;
  finishedAt: string | null;
}

const ENDED_BADLY = new Set(['failed', 'timed_out', 'cancelled']);

/**
 * Status of each task id, derived from the events. A task that never started is pending;
 * one still running when the run failed (or was cancelled) shares that ending.
 */
export function taskStates(events: RunEvent[], runStatus?: string | null): Record<string, TaskState> {
  const states: Record<string, TaskState> = {};
  let waiting = false;
  let finalStatus = runStatus ?? null;
  for (const event of events) {
    const d = event.data as EventData;
    const taskId = str(d.task_id);
    if (event.type === 'task_started' && taskId) {
      states[taskId] = { status: 'running', startedAt: event.at, finishedAt: null };
    } else if (event.type === 'task_finished' && taskId) {
      states[taskId] = { status: 'done', startedAt: states[taskId]?.startedAt ?? null, finishedAt: event.at };
    } else if (event.type === 'status') {
      const status = str(d.status);
      waiting = status === 'waiting_for_approval';
      if (['succeeded', 'failed', 'timed_out', 'cancelled'].includes(status)) finalStatus = status;
    }
  }
  for (const state of Object.values(states)) {
    if (state.status !== 'running') continue;
    if (finalStatus && ENDED_BADLY.has(finalStatus)) state.status = finalStatus === 'cancelled' ? 'cancelled' : 'failed';
    else if (waiting) state.status = 'waiting';
  }
  return states;
}

// ── trace tree ───────────────────────────────────────────────────────

export type TraceKind = 'task' | 'model' | 'tool' | 'approval' | 'notice' | 'error' | 'result';
export type TraceStatus = 'running' | 'ok' | 'failed' | 'denied' | 'blocked' | 'waiting' | 'info';

export interface TraceNode {
  id: string;
  kind: TraceKind;
  label: string;
  status: TraceStatus;
  /** Sequence number of the event that opened this node (links to the console line). */
  seq: number;
  startAt: string;
  endAt: string | null;
  detail?: string;
  children: TraceNode[];
}

function outcomeStatus(data: EventData): TraceStatus {
  const outcome = str(data.outcome);
  if (data.ok !== false) return 'ok';
  if (outcome === 'denied') return 'denied';
  if (outcome === 'blocked_dry_run') return 'blocked';
  return 'failed';
}

/** Task → model turns → tool calls (with their approvals), plus notices, errors and the result. */
export function buildTrace(events: RunEvent[]): TraceNode[] {
  const roots: TraceNode[] = [];
  const tasks = new Map<string, TraceNode>();
  const lastModel = new Map<string, TraceNode>();
  const tools = new Map<string, TraceNode>();
  const approvals = new Map<string, TraceNode>();

  const parentFor = (taskId: string): TraceNode[] => {
    const model = lastModel.get(taskId);
    if (model) return model.children;
    const task = tasks.get(taskId);
    return task ? task.children : roots;
  };
  const closeModel = (taskId: string, at: string) => {
    const model = lastModel.get(taskId);
    if (model && model.endAt === null) {
      model.endAt = at;
      if (model.status === 'running') model.status = 'ok';
    }
  };

  for (const event of events) {
    const d = event.data as EventData;
    const taskId = str(d.task_id);
    const seq = event.seq;
    switch (event.type) {
      case 'task_started': {
        const node: TraceNode = {
          id: `task:${taskId}:${seq}`,
          kind: 'task',
          label: `${str(d.role) || 'Agent'} · ${str(d.description) || taskId}`,
          status: 'running',
          seq,
          startAt: event.at,
          endAt: null,
          detail: taskId,
          children: [],
        };
        tasks.set(taskId, node);
        lastModel.delete(taskId);
        roots.push(node);
        break;
      }
      case 'model_call': {
        closeModel(taskId, event.at);
        const node: TraceNode = {
          id: `model:${seq}`,
          kind: 'model',
          label: `Model call ${str(d.step)}${d.model ? ` · ${str(d.model)}` : ''}`,
          status: 'running',
          seq,
          startAt: event.at,
          endAt: null,
          children: [],
        };
        (tasks.get(taskId)?.children ?? roots).push(node);
        lastModel.set(taskId, node);
        break;
      }
      case 'message':
        // The model's reply for this task arrived: its call is over.
        closeModel(taskId, event.at);
        break;
      case 'tool_call': {
        // The model asked for this tool, so its call is over; the tool is part of that turn.
        closeModel(taskId, event.at);
        const node: TraceNode = {
          id: `tool:${str(d.call_id) || seq}`,
          kind: 'tool',
          label: str(d.tool),
          status: 'running',
          seq,
          startAt: event.at,
          endAt: null,
          detail: str(d.arguments),
          children: [],
        };
        parentFor(taskId).push(node);
        tools.set(str(d.call_id), node);
        break;
      }
      case 'tool_result': {
        const node = tools.get(str(d.call_id));
        if (node) {
          node.status = outcomeStatus(d);
          node.endAt = event.at;
        }
        break;
      }
      case 'approval_request': {
        const node: TraceNode = {
          id: `approval:${str(d.approval_id)}`,
          kind: 'approval',
          label: `Approval for ${str(d.tool)}`,
          status: 'waiting',
          seq,
          startAt: event.at,
          endAt: null,
          detail: str(d.arguments),
          children: [],
        };
        const open = [...tools.values()].reverse().find((t) => t.label === str(d.tool) && t.status === 'running');
        (open ? open.children : parentFor(taskId)).push(node);
        approvals.set(str(d.approval_id), node);
        break;
      }
      case 'approval_decision': {
        const node = approvals.get(str(d.approval_id));
        if (node) {
          node.status = d.approved ? 'ok' : 'denied';
          node.endAt = event.at;
          node.label = `${node.label} · ${d.approved ? 'approved' : 'declined'}`;
        }
        break;
      }
      case 'task_finished': {
        closeModel(taskId, event.at);
        const node = tasks.get(taskId);
        if (node) {
          node.status = 'ok';
          node.endAt = event.at;
        }
        break;
      }
      case 'notice':
        parentFor(taskId).push({
          id: `notice:${seq}`,
          kind: 'notice',
          label: str(d.message),
          status: 'info',
          seq,
          startAt: event.at,
          endAt: event.at,
          children: [],
        });
        break;
      case 'error':
        roots.push({
          id: `error:${seq}`,
          kind: 'error',
          label: `${str(d.code) || 'error'}: ${str(d.message)}`,
          status: 'failed',
          seq,
          startAt: event.at,
          endAt: event.at,
          children: [],
        });
        break;
      case 'result':
        roots.push({
          id: `result:${seq}`,
          kind: 'result',
          label: 'Result',
          status: 'ok',
          seq,
          startAt: event.at,
          endAt: event.at,
          children: [],
        });
        break;
      default:
        break;
    }
  }
  return roots;
}

/** Elapsed time between two event timestamps, in ms (null when not both known). */
export function nodeMillis(node: TraceNode): number | null {
  if (!node.endAt) return null;
  const a = eventTime(node.startAt);
  const b = eventTime(node.endAt);
  return a === null || b === null ? null : Math.max(0, b - a);
}

// ── console lines ────────────────────────────────────────────────────

export type LineTone = 'dim' | 'ink' | 'ok' | 'acc' | 'warn' | 'err';
export type LineGroup = 'steps' | 'tools' | 'model' | 'problems' | 'status';

export interface ConsoleLine {
  seq: number;
  at: string;
  type: string;
  actor: string;
  text: string;
  tone: LineTone;
  group: LineGroup;
  detail?: string;
  /** Set on approval requests, so the console can offer Allow / Deny. */
  approvalId?: string;
  /** Shown only in Developer mode. */
  developerOnly?: boolean;
}

const STATUS_TEXT: Record<string, string> = {
  queued: 'Queued — waiting for a worker',
  preparing: 'Starting the agent',
  running: 'Running',
  waiting_for_approval: 'Waiting for your approval',
  succeeded: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
  timed_out: 'Timed out',
};

export function toolOutcomeText(tool: string, data: EventData): string {
  const outcome = str(data.outcome);
  if (data.ok !== false) {
    const sources = Array.isArray(data.sources) ? data.sources.length : 0;
    return `${tool} returned a result${sources ? ` · ${sources} ${sources === 1 ? 'source' : 'sources'}` : ''}`;
  }
  if (outcome === 'blocked_dry_run') return `${tool} was blocked (dry run: nothing was sent)`;
  if (outcome === 'denied') return `${tool} was not allowed`;
  return `${tool} failed`;
}

/** One line per meaningful event. `toolName` maps a tool id to a display name. */
export function consoleLines(events: RunEvent[], toolName: (id: string) => string = (id) => id): ConsoleLine[] {
  const lines: ConsoleLine[] = [];
  for (const event of events) {
    const d = event.data as EventData;
    const base = { seq: event.seq, at: event.at, type: event.type, actor: str(d.task_id) || 'run' };
    switch (event.type) {
      case 'status': {
        const status = str(d.status);
        const failed = ['failed', 'timed_out'].includes(status);
        const text = STATUS_TEXT[status] ?? `Status: ${status}`;
        lines.push({
          ...base,
          actor: 'run',
          text: d.code ? `${text} · ${str(d.code)}: ${str(d.message)}` : text,
          tone: failed ? 'err' : status === 'succeeded' ? 'ok' : status === 'waiting_for_approval' ? 'warn' : 'dim',
          group: failed ? 'problems' : 'status',
        });
        break;
      }
      case 'notice':
        lines.push({ ...base, text: str(d.message), tone: 'warn', group: 'steps', detail: str(d.code) || undefined });
        break;
      case 'task_started':
        lines.push({
          ...base,
          text: `${str(d.role) || 'Agent'} started: ${str(d.description)}`,
          tone: 'acc',
          group: 'steps',
        });
        break;
      case 'task_finished':
        lines.push({ ...base, text: 'Step finished', tone: 'ok', group: 'steps', detail: str(d.output) });
        break;
      case 'model_call':
        lines.push({
          ...base,
          text: `Model call ${str(d.step)}${d.model ? ` · ${str(d.model)}` : ''}`,
          tone: 'dim',
          group: 'model',
          developerOnly: true,
        });
        break;
      case 'message':
        lines.push({ ...base, text: 'Reply received', tone: 'ink', group: 'model', detail: str(d.content), developerOnly: true });
        break;
      case 'usage':
        lines.push({
          ...base,
          actor: 'run',
          text:
            d.measured === false || d.total_tokens === null || d.total_tokens === undefined
              ? 'Token usage not reported by the provider'
              : `Tokens so far: ${str(d.total_tokens)} (${str(d.prompt_tokens)} in · ${str(d.completion_tokens)} out)`,
          tone: 'dim',
          group: 'model',
          developerOnly: true,
        });
        break;
      case 'tool_call':
        lines.push({ ...base, text: `Calls ${toolName(str(d.tool))}`, tone: 'warn', group: 'tools', detail: str(d.arguments) });
        break;
      case 'tool_result': {
        const ok = d.ok !== false;
        lines.push({
          ...base,
          text: toolOutcomeText(toolName(str(d.tool)), d),
          tone: ok ? 'ok' : 'err',
          group: ok ? 'tools' : 'problems',
          detail: str(d.output),
        });
        break;
      }
      case 'approval_request':
        lines.push({
          ...base,
          text: `Asks to use ${toolName(str(d.tool))} — nothing happens unless you allow it`,
          tone: 'warn',
          group: 'tools',
          detail: str(d.arguments),
          approvalId: str(d.approval_id),
        });
        break;
      case 'approval_decision':
        lines.push({
          ...base,
          text: d.approved ? 'Approved by a person' : `Declined${d.reason ? `: ${str(d.reason)}` : ''}`,
          tone: d.approved ? 'ok' : 'warn',
          group: 'tools',
        });
        break;
      case 'result': {
        const citations = Array.isArray(d.citations) ? d.citations.length : 0;
        lines.push({
          ...base,
          actor: 'run',
          text: `Result ready${citations ? ` · ${citations} ${citations === 1 ? 'source' : 'sources'}` : ''}`,
          tone: 'ok',
          group: 'steps',
        });
        break;
      }
      case 'error':
        lines.push({ ...base, actor: 'run', text: `${str(d.code) || 'error'}: ${str(d.message)}`, tone: 'err', group: 'problems' });
        break;
      case 'token':
        break; // streamed text is shown live, and in full by the reply and the result
      default:
        lines.push({ ...base, text: event.type, tone: 'dim', group: 'status', developerOnly: true });
    }
  }
  return lines;
}

// ── tools and summary ────────────────────────────────────────────────

export interface ToolUse {
  tool: string;
  outcome: string;
  seq: number;
}

/** Each tool call with its outcome (``pending`` until a result is recorded). */
export function toolUses(events: RunEvent[]): ToolUse[] {
  const outcomes = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'tool_result') continue;
    const d = event.data as EventData;
    outcomes.set(str(d.call_id), d.ok === false ? str(d.outcome) || 'failed' : 'ok');
  }
  return events
    .filter((e) => e.type === 'tool_call')
    .map((e) => {
      const d = e.data as EventData;
      return { tool: str(d.tool), outcome: outcomes.get(str(d.call_id)) ?? 'pending', seq: e.seq };
    });
}

export const OUTCOME_LABEL: Record<string, string> = {
  ok: 'ok',
  denied: 'not allowed',
  blocked_dry_run: 'blocked (dry run)',
  failed: 'failed',
  crashed: 'crashed',
  pending: 'no result yet',
};

/** Measured token use: a number, or a reason it is not known. */
export function tokensLabel(run: Pick<Run, 'usage'>): string {
  const usage = run.usage;
  if (!usage) return 'not measured';
  if (usage.measured === false || usage.total_tokens === null || usage.total_tokens === undefined) return 'not measured';
  const parts = [`${usage.total_tokens.toLocaleString()}`];
  if (usage.prompt_tokens != null && usage.completion_tokens != null) {
    parts.push(`(${usage.prompt_tokens.toLocaleString()} in · ${usage.completion_tokens.toLocaleString()} out)`);
  }
  return parts.join(' ');
}

export function citationLabel(c: Citation): string {
  return `[${c.n}] ${c.title ?? c.ref ?? 'source'}${c.locator ? ` · ${c.locator}` : ''}`;
}

/** The trace document for download: the run and its events exactly as served. */
export function traceDocument(run: Run, events: RunEvent[]): string {
  return `${JSON.stringify({ run, events }, null, 2)}\n`;
}

export function traceFilename(run: Pick<Run, 'id' | 'agent_name'>): string {
  const slug = run.agent_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
  return `${slug}-run-${run.id.slice(0, 8)}.trace.json`;
}

/** The tree without model turns (their tool calls move up to the task): Simple mode. */
export function withoutModelTurns(nodes: TraceNode[]): TraceNode[] {
  return nodes.flatMap((node) =>
    node.kind === 'model' ? withoutModelTurns(node.children) : [{ ...node, children: withoutModelTurns(node.children) }],
  );
}

/** Ids of every node with children (to expand the whole tree). */
export function branchIds(nodes: TraceNode[]): string[] {
  return nodes.flatMap((node) => (node.children.length ? [node.id, ...branchIds(node.children)] : []));
}

/** The latest token usage a running run reported (its events), shaped like the run's usage. */
export function latestUsage(events: RunEvent[]): Run['usage'] {
  const event = [...events].reverse().find((e) => e.type === 'usage');
  if (!event) return null;
  const d = event.data as EventData;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    prompt_tokens: num(d.prompt_tokens),
    completion_tokens: num(d.completion_tokens),
    total_tokens: num(d.total_tokens),
    model_calls: num(d.model_calls),
    measured: typeof d.measured === 'boolean' ? d.measured : null,
  };
}

// ── tools of a specification ─────────────────────────────────────────

interface SpecTools {
  tools?: { id: string; template: string }[] | null;
}

/** Display name for a tool id in the events: the catalogue title of its template. */
export function toolNamer(catalog: Pick<CatalogTool, 'name' | 'title'>[], spec: SpecTools | null | undefined) {
  return (id: string): string => {
    const template = spec?.tools?.find((t) => t.id === id)?.template ?? id;
    return catalog.find((c) => c.name === template)?.title ?? id;
  };
}

/** Tool ids of the specification that change external systems (blocked in a dry run). */
export function writingTools(catalog: Pick<CatalogTool, 'name' | 'writes'>[], spec: SpecTools | null | undefined): string[] {
  return (spec?.tools ?? [])
    .filter((t) => catalog.find((c) => c.name === t.template)?.writes)
    .map((t) => t.id);
}
