// Immutable versions of the specification: history, view, restore and compare.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Version } from '@/api/types';
import { VersionCompare } from '@/components/files/VersionCompare';
import { CodeView } from '@/components/files/CodeView';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Pill } from '@/components/primitives/Pill';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { ErrorState, Loading } from '@/components/ui/feedback';
import { CopyButton, KeyValue, Page, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { dateTime, timeAgo } from '@/lib/format';
import { projectPath } from '@/lib/navigation';
import { usePrefs } from '@/lib/prefs';
import { useAsync } from '@/lib/useAsync';
import type { AgentTabProps } from './AgentWorkspace';

const PLANNER: Record<string, string> = {
  model: 'designed by a model',
  rules: 'drafted from keywords',
  template: 'from a template',
  manual: 'edited by hand',
};

export function VersionsTab({ agent, onAgent }: AgentTabProps) {
  const { developer } = usePrefs();
  const toast = useToast();
  const current = agent.version ?? 0;
  const list = useAsync(() => agents.versions(agent.id), [agent.id, current]);
  const [restore, setRestore] = useState<Version | null>(null);
  const [view, setView] = useState<number | null>(null);
  const detail = useAsync(() => (view ? agents.version(agent.id, view) : Promise.resolve(null)), [agent.id, view]);
  const [pair, setPair] = useState<[number, number] | null>(null);

  // Default comparison: the previous version against the current one.
  useEffect(() => {
    if (pair || !list.data || list.data.length < 2) return;
    const numbers = list.data.map((v) => v.number).sort((a, b) => b - a);
    setPair([numbers[1], numbers[0]]);
  }, [list.data, pair]);

  return (
    <Page width={1320}>
      <div className="ag-stack" style={{ gap: 20 }}>
        <Panel title="Versions" padded={false}>
          {list.loading && <div style={{ padding: 16 }}><Loading padded={false} /></div>}
          {list.error && <div style={{ padding: 16 }}><ErrorState error={list.error} onRetry={list.reload} /></div>}
          {list.data?.map((v) => (
            <div key={v.id} className="ag-list-row" style={{ padding: '12px 16px' }}>
              <div className="ag-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>Version {v.number}</span>
                  {v.number === current && <Pill variant="accent">current</Pill>}
                  {v.runnable ? <Pill variant="ok">runs here</Pill> : <Pill>export only</Pill>}
                  {v.validation.errors?.length ? <Pill variant="err">{v.validation.errors.length} errors</Pill> : null}
                  {v.validation.warnings?.length ? <Pill variant="warn">{v.validation.warnings.length} warnings</Pill> : null}
                </span>
                <span className="ag-small" title={dateTime(v.created_at)}>
                  {dateTime(v.created_at)} · {timeAgo(v.created_at)}
                </span>
              </div>
              <div className="ag-small" style={{ marginTop: 4 }}>
                {v.note ?? 'Created'}
                {v.planner ? ` · ${PLANNER[v.planner] ?? v.planner}` : ''}
                {' · '}
                <span className="ag-mono" title={v.spec_hash}>
                  {developer ? v.spec_hash : `${v.spec_hash.slice(0, 19)}…`}
                </span>
              </div>
              <div className="ag-row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" variant="ghost" onClick={() => setView(v.number)}>
                  <Icon name="eye" size={12} /> View specification
                </Button>
                <Link to={`${projectPath(agent.id, 'files')}${v.number === current ? '' : `?version=${v.number}`}`} className="ag-btn ag-btn-ghost ag-btn-sm">
                  <Icon name="doc" size={12} /> Files
                </Link>
                {v.number !== current && current > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPair([v.number, current]);
                      document.getElementById('compare-versions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                  >
                    <Icon name="layers" size={12} /> Compare with current
                  </Button>
                )}
                {v.number !== current && (
                  <Button size="sm" variant="ghost" onClick={() => setRestore(v)}>
                    <Icon name="history" size={12} /> Restore
                  </Button>
                )}
              </div>
            </div>
          ))}
        </Panel>

        {list.data && (
          <Panel title="Compare versions" id="compare-versions">
            {pair || list.data.length < 2 ? (
              <VersionCompare
                agentId={agent.id}
                versions={list.data}
                from={pair?.[0] ?? current}
                to={pair?.[1] ?? current}
                onChange={(from, to) => setPair([from, to])}
              />
            ) : (
              <Loading padded={false} />
            )}
          </Panel>
        )}
      </div>

      {restore && (
        <ConfirmDialog
          title={`Restore version ${restore.number}?`}
          confirmLabel="Restore"
          onClose={() => setRestore(null)}
          onConfirm={async () => {
            const updated = await agents.restore(agent.id, restore.number);
            onAgent(updated);
            toast(`Restored as version ${updated.version}`);
          }}
        >
          This creates a new version with the same specification as version {restore.number}. No version is deleted or changed.
          {agent.published && ' A published API endpoint keeps serving the version it was published with until you publish again.'}
        </ConfirmDialog>
      )}
      {view && (
        <Dialog title={`Version ${view} specification`} onClose={() => setView(null)} width={900}>
          {detail.loading && <Loading padded={false} />}
          {detail.error && <ErrorState error={detail.error} />}
          {detail.data && (
            <div className="ag-stack" style={{ gap: 12 }}>
              <KeyValue
                rows={[
                  ['Hash', <span className="ag-mono" key="h">{detail.data.spec_hash}</span>],
                  ['Engine', <span className="ag-mono" key="e">{detail.data.engine_version} · runtime {detail.data.runtime_version}</span>],
                  ['Created', dateTime(detail.data.created_at)],
                ]}
              />
              <div className="ag-row" style={{ justifyContent: 'flex-end' }}>
                <CopyButton text={JSON.stringify(detail.data.spec, null, 2)} label="Copy JSON" />
              </div>
              <CodeView content={JSON.stringify(detail.data.spec, null, 2)} language="json" maxHeight={460} label={`Specification of version ${view}`} />
            </div>
          )}
        </Dialog>
      )}
    </Page>
  );
}
