// Export center › Download: what the version is, its checks, every download format the
// server offers for it, and artifact changes that create the next version.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { ship as shipApi, type ExportFormatId } from '@/api/ship';
import type { Agent } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Checkbox } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { Toggle } from '@/components/primitives/Toggle';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { KeyValue, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { bytes, dateTime } from '@/lib/format';
import { useCapabilities } from '@/lib/session';
import { parseValidationReport } from '@/lib/ship';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';
import { Checklist, DownloadResult, type CheckItem } from './parts';
import { useVerifiedDownload, type ShipVersion } from './useShip';

const FORMAT_HINT: Record<ExportFormatId, string> = {
  zip: 'Unzip and follow README.md. Runs without Agent Generator.',
  vscode: 'Open the folder (or the .code-workspace file) in VS Code. It adds run, chat and test tasks and recommends the Python extension.',
  colab: 'In Google Colab choose File › Upload notebook, then run the cells in order.',
  hf_space: 'Push it to a Hugging Face Space with git. See the Hugging Face tab.',
};

export function DownloadSection({ agent, ship, setAgent }: { agent: Agent; ship: ShipVersion; setAgent: (agent: Agent) => void }) {
  const v = ship.detail.data;
  const number = ship.number;
  const formats = useAsync(() => (number ? shipApi.formats(agent.id, number) : Promise.resolve(null)), [agent.id, number]);
  const download = useVerifiedDownload(agent.id);
  const [withDocs, setWithDocs] = useState(false);
  const files = ship.files.data ?? [];
  const hasReport = files.some((f) => f.path === 'validation-report.json');
  const report = useAsync(
    () =>
      number && hasReport
        ? agents.file(agent.id, 'validation-report.json', number).then((f) => parseValidationReport(f.content))
        : Promise.resolve(null),
    [agent.id, number, hasReport],
  );

  if (!number) return <Notice>This agent has no saved version to export.</Notice>;
  if (ship.detail.error) return <ErrorState error={ship.detail.error} onRetry={ship.detail.reload} title="Couldn't load this version" />;
  if (!v) return <Loading label="Loading version…" />;

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const checks: CheckItem[] = [];
  if (report.data) {
    for (const check of report.data.checks) {
      checks.push({ state: check.status === 'passed' ? 'ok' : 'fail', title: check.name, detail: check.status === 'passed' ? undefined : check.status });
    }
    for (const warning of report.data.warnings) checks.push({ state: 'warn', title: 'Warning', detail: warning });
  } else if (!v.runnable) {
    checks.push({
      state: 'ok',
      title: 'Python syntax and static code scan',
      detail: 'Checked when this version was generated; a version that fails them is not stored.',
    });
    for (const error of v.validation.errors ?? []) checks.push({ state: 'info', title: 'Does not run on this server', detail: error });
  }

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <div className="ag-ship-main">
        <Panel title="Download">
          <div className="ag-stack" style={{ gap: 14 }}>
            <div className="ag-small">
              Every format is built from version {number} exactly as stored. The same version and format always produce the same bytes. Secret values are
              never included; templates list secret names only.
            </div>
            <label className="ag-row" style={{ fontSize: 13, cursor: agent.knowledge_files ? 'pointer' : 'default', flexWrap: 'wrap' }}>
              <Checkbox checked={withDocs} onChange={setWithDocs} disabled={!agent.knowledge_files} />
              Include the document index ({agent.knowledge_files} {agent.knowledge_files === 1 ? 'document' : 'documents'}; your uploaded content)
              <span className="ag-small">· ZIP formats only</span>
            </label>
            {formats.loading && <Loading padded={false} label="Checking formats…" />}
            {formats.error && <ErrorState error={formats.error} onRetry={formats.reload} title="Couldn't load the formats" />}
            {formats.data && (
              <div className="ag-ship-formats">
                {formats.data.map((f) => (
                  <div key={f.id} className="ag-card">
                    <div className="ag-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                      <span className="ag-h4">{f.name}</span>
                      {f.available ? <Pill variant="ok">available</Pill> : <Pill>not available</Pill>}
                    </div>
                    <div className="ag-small">{f.description}</div>
                    <div className="ag-small ag-mono" style={{ overflowWrap: 'anywhere' }}>{f.filename}</div>
                    {f.available ? (
                      <div className="ag-small">{FORMAT_HINT[f.id]}</div>
                    ) : (
                      <div className="ag-small" style={{ color: tokens.warnFg }}>{f.reason}</div>
                    )}
                    <div className="ag-row" style={{ marginTop: 'auto', gap: 6, flexWrap: 'wrap' }}>
                      <Button
                        size="sm"
                        variant={f.id === 'zip' ? 'primary' : 'ghost'}
                        disabled={!f.available || download.busy}
                        onClick={() =>
                          void download.run({
                            version: number,
                            format: f.id,
                            expectedHash: v.spec_hash,
                            includeKnowledge: withDocs && f.id !== 'colab',
                          })
                        }
                      >
                        <Icon name="download" size={13} /> {download.busy ? 'Preparing…' : 'Download'}
                      </Button>
                      {f.id === 'hf_space' && (
                        <Link to={`?target=huggingface${ship.isCurrent ? '' : `&version=${number}`}`} className="ag-btn ag-btn-quiet ag-btn-sm">
                          Space settings
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <InlineError error={download.error} />
            {download.last && <DownloadResult record={download.last} />}
          </div>
        </Panel>

        <div className="ag-stack" style={{ gap: 20 }}>
          <Panel title="Artifact">
            <KeyValue
              rows={[
                ['Framework', <span className="ag-mono" key="f">{v.spec.framework}</span>],
                ['Artifact mode', <span className="ag-mono" key="m">{v.spec.artifact_mode ?? 'code_only'}</span>],
                ['Files', ship.files.data ? `${files.length} files · ${bytes(totalBytes)}` : '…'],
                ['Runs here', v.runnable ? 'Yes — LangGraph runtime, with offline tests and a Dockerfile' : 'No — export only'],
                ['Generated by', <span className="ag-mono" key="e">engine {v.engine_version} · runtime {v.runtime_version}</span>],
                ['Created', dateTime(v.created_at)],
                ['Spec hash', <span className="ag-mono" key="h">{v.spec_hash}</span>],
              ]}
            />
          </Panel>
          <Panel title="Checks at generation">
            {report.loading && <Loading padded={false} />}
            {report.error && <InlineError error={report.error} />}
            {checks.length > 0 ? <Checklist items={checks} /> : !report.loading && <div className="ag-small">No checks were recorded for this version.</div>}
            {report.data?.note && <div className="ag-small" style={{ marginTop: 12 }}>{report.data.note}</div>}
          </Panel>
        </div>
      </div>

      <ArtifactChanges agent={agent} ship={ship} setAgent={setAgent} />
    </div>
  );
}

type Change = { label: string; on: boolean };

function ArtifactChanges({ agent, ship, setAgent }: { agent: Agent; ship: ShipVersion; setAgent: (agent: Agent) => void }) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const spec = agent.current_version?.spec;
  const [pending, setPending] = useState<Change | null>(null);
  if (!spec) return null;
  const framework = capabilities.frameworks.find((f) => f.id === spec.framework);
  const wrapper = Boolean(spec.runtime?.mcp_wrapper);
  const nextVersion = (agent.version ?? 0) + 1;

  return (
    <Panel title="Change the artifact">
      <div className="ag-stack" style={{ gap: 16 }}>
        <div className="ag-small">
          Versions never change. Each change below saves the current specification with one setting changed as version {nextVersion}; earlier versions,
          their exports and any published endpoint stay as they are.
          {!ship.isCurrent && ` You are viewing version ${ship.number}; changes start from the current version ${agent.version}.`}
        </div>

        <div className="ag-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>HTTP wrapper</div>
            <div className="ag-small ag-mono">runtime.mcp_wrapper</div>
          </div>
          <div className="ag-stack" style={{ gap: 6 }}>
            <label className="ag-row" style={{ fontSize: 13 }}>
              <Toggle
                checked={wrapper}
                disabled={!framework?.mcp_wrapper}
                onChange={(on) => setPending({ label: on ? 'Add the HTTP wrapper' : 'Remove the HTTP wrapper', on })}
                label="HTTP wrapper"
              />
              {wrapper ? 'On' : 'Off'}
            </label>
            {framework?.mcp_wrapper ? (
              <div className="ag-small">
                Appends a FastAPI app with <span className="ag-mono">POST /invoke</span> on port 8080 to <span className="ag-mono">main.py</span>. It is a
                plain HTTP endpoint without authentication — not an MCP protocol server — it runs the workflow once when started, and{' '}
                <span className="ag-mono">fastapi</span> and <span className="ag-mono">uvicorn</span> are not added to requirements.txt. Not run or
                verified by this server.
              </div>
            ) : (
              <div className="ag-small">{framework?.mcp_wrapper_reason ?? 'Not available for this framework.'}</div>
            )}
          </div>
        </div>

        <div className="ag-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Artifact mode</div>
            <div className="ag-small ag-mono">artifact_mode</div>
          </div>
          <div className="ag-stack" style={{ gap: 6 }}>
            <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {(framework?.artifact_modes ?? []).map((mode) => (
                <Pill key={mode} variant={mode === (spec.artifact_mode ?? 'code_only') ? 'accent' : 'default'} mono>
                  {mode}
                </Pill>
              ))}
            </div>
            <div className="ag-small">
              {framework?.artifact_mode_applied
                ? 'Supported modes for this framework.'
                : `Shown for reference. This server's ${spec.framework} generator writes the same files for every artifact mode, so changing it would only create a version with identical files.`}
            </div>
          </div>
        </div>

        <div className="ag-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Serve an API</div>
            <div className="ag-small ag-mono">runtime.serve_api</div>
          </div>
          <div className="ag-small">
            No generator on this server reads this setting yet.{' '}
            {agent.runnable ? (
              <>
                To call this agent over HTTPS, <Link to="?target=api" className="ag-link">publish it as an API endpoint</Link>.
              </>
            ) : (
              'For an HTTP endpoint in an export-only project, use the HTTP wrapper above where it is available.'
            )}
          </div>
        </div>
      </div>

      {pending && (
        <ConfirmDialog
          title={`${pending.label}?`}
          confirmLabel={`Save as version ${nextVersion}`}
          onClose={() => setPending(null)}
          onConfirm={async () => {
            // The engine's RuntimeSpec defaults, used where the stored spec omits a field.
            const runtime = { serve_api: false, mcp_port: 8080, healthcheck_path: '/health', ...spec.runtime, mcp_wrapper: pending.on };
            const next = { ...spec, runtime };
            const updated = await agents.update(agent.id, {
              spec: next,
              note: pending.on ? 'Added the HTTP wrapper' : 'Removed the HTTP wrapper',
            });
            setAgent(updated);
            ship.showCurrent();
            toast(`Saved as version ${updated.version}`);
          }}
        >
          This saves the current specification with <span className="ag-mono">runtime.mcp_wrapper</span> set to {String(pending.on)} as version {nextVersion} and
          regenerates its files. Version {agent.version} stays unchanged.
        </ConfirmDialog>
      )}
    </Panel>
  );
}
