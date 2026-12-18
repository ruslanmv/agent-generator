// Runtime / container workspace for one project (UX-17): Configure → Environment &
// secrets → Build → Publish → Published. Everything shown is read from the version's real
// Dockerfile and manifest. This server does not build, push or run images, so those steps
// say so and give the real alternative: the build context download and the commands.

import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import type { Agent } from '@/api/types';
import { CodeView } from '@/components/files/CodeView';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ProjectScope } from '@/components/shell/ProjectScope';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field } from '@/components/ui/forms';
import { KeyValue, Page, PageHeader, Panel } from '@/components/ui/layout';
import { useToast } from '@/components/ui/Toast';
import { destination, destinationPath, projectPath } from '@/lib/navigation';
import { fs } from '@/lib/platform';
import { useCapabilities } from '@/lib/session';
import {
  defaultCommand,
  dockerCommands,
  envTemplate,
  imageRefProblems,
  imageTag,
  parseDockerfile,
  registryCommands,
  requiredSecretNames,
} from '@/lib/ship';
import { useAsync } from '@/lib/useAsync';
import { CodeCommands, DownloadResult, VersionPicker } from '@/pages/export/parts';
import { useShipVersion, useVerifiedDownload, type ShipVersion } from '@/pages/export/useShip';
import '@/pages/export/export.css';

const STEPS = ['Configure', 'Environment & secrets', 'Build', 'Publish', 'Published'] as const;

export function RuntimePage() {
  return (
    <ProjectScope section="runtime">
      {({ agent }) => <RuntimeWorkspace key={agent.id} agent={agent} />}
    </ProjectScope>
  );
}

function RuntimeWorkspace({ agent }: { agent: Agent }) {
  const capabilities = useCapabilities();
  const ship = useShipVersion(agent);
  const [step, setStep] = useState(0);
  const v = ship.detail.data;
  const hasDockerfile = Boolean(ship.files.data?.some((f) => f.path === 'Dockerfile'));
  const registry = capabilities.publish_targets.find((t) => t.id === 'docker_registry');
  const states = [
    ship.files.data ? (hasDockerfile ? 'Dockerfile ready' : 'no Dockerfile') : '…',
    ship.manifest ? 'names only' : v && !v.runnable ? 'see README' : '…',
    capabilities.container_builds.available ? 'available' : 'you build it',
    registry?.available ? 'available' : 'you push it',
    'nothing deployed here',
  ];

  return (
    <Page width={1320}>
      <PageHeader
        eyebrow="Runtime"
        title={`Container for ${agent.name}`}
        subtitle="Package a version as a container image. This server prepares the build context and the commands; you build, push and run the image with your own tools."
        actions={
          <Link to={destinationPath(destination('export'), agent.id)} className="ag-btn ag-btn-ghost ag-btn-sm">
            <Icon name="download" size={13} /> Export center
          </Link>
        }
      />
      {ship.versions.data?.length === 0 ? (
        <Notice>This project has no saved version yet. Generate one first.</Notice>
      ) : (
        <>
          <VersionPicker agent={agent} ship={ship} />
          <nav aria-label="Container steps">
            <ol className="ag-steps">
              {STEPS.map((label, i) => (
                <li key={label}>
                  <button type="button" aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>
                    <span className="ag-step-num">{i + 1}</span>
                    <span>
                      {label} <span className="ag-step-state">· {states[i]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <section aria-label={STEPS[step]}>
            {ship.detail.error && <ErrorState error={ship.detail.error} onRetry={ship.detail.reload} />}
            {!v && !ship.detail.error && <Loading label="Loading version…" />}
            {v && step === 0 && <ConfigureStep agent={agent} ship={ship} hasDockerfile={hasDockerfile} />}
            {v && step === 1 && <EnvironmentStep agent={agent} ship={ship} />}
            {v && step === 2 && <BuildStep agent={agent} ship={ship} hasDockerfile={hasDockerfile} />}
            {v && step === 3 && <PublishStep ship={ship} hasDockerfile={hasDockerfile} />}
            {v && step === 4 && <PublishedStep agent={agent} ship={ship} hasDockerfile={hasDockerfile} />}
          </section>
          <div className="ag-row" style={{ justifyContent: 'space-between', marginTop: 20, flexWrap: 'wrap' }}>
            <Button size="sm" variant="ghost" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
              <Icon name="arrow-l" size={13} /> Back
            </Button>
            {step < STEPS.length - 1 && (
              <Button size="sm" variant="primary" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
                Next: {STEPS[step + 1]} <Icon name="arrow" size={13} />
              </Button>
            )}
          </div>
        </>
      )}
    </Page>
  );
}

function ConfigureStep({ agent, ship, hasDockerfile }: { agent: Agent; ship: ShipVersion; hasDockerfile: boolean }) {
  const v = ship.detail.data!;
  const number = ship.number!;
  const dockerfile = useAsync(
    () => (hasDockerfile ? agents.file(agent.id, 'Dockerfile', number) : Promise.resolve(null)),
    [agent.id, number, hasDockerfile],
  );
  if (ship.files.loading) return <Loading padded={false} />;
  if (ship.files.error) return <ErrorState error={ship.files.error} onRetry={ship.files.reload} />;
  if (!hasDockerfile) {
    return (
      <Notice tone="warn" title={`Version ${number} has no Dockerfile`}>
        It is a {v.spec.framework} project, which this server exports as source only. Only LangGraph versions include a Dockerfile, offline tests and a
        command-line runtime. Download the project from the Export center and containerise it yourself, or create a LangGraph version.
      </Notice>
    );
  }
  if (dockerfile.error) return <ErrorState error={dockerfile.error} onRetry={dockerfile.reload} />;
  if (!dockerfile.data) return <Loading padded={false} />;
  const info = parseDockerfile(dockerfile.data.content);
  const command = defaultCommand(info);
  return (
    <div className="ag-ship-grid">
      <Panel title="What the image does">
        <div className="ag-stack" style={{ gap: 14 }}>
          <KeyValue
            rows={[
              ['Base image', <span key="b" className="ag-mono">{info.base ?? 'not set'}</span>],
              [
                'Ports',
                info.expose.length ? (
                  <span key="p" className="ag-mono">{info.expose.join(', ')}</span>
                ) : (
                  'None — a command-line program, not a web server'
                ),
              ],
              ['Default command', <span key="c" className="ag-mono" style={{ overflowWrap: 'anywhere' }}>{command ?? 'not set'}</span>],
              ['Runs as', <span key="u" className="ag-mono">{info.user ?? 'root (no USER instruction)'}</span>],
              ['Working directory', <span key="w" className="ag-mono">{info.workdir ?? '/'}</span>],
              ['Image tag', <span key="t" className="ag-mono">{imageTag(v.spec.name, number)}</span>],
            ]}
          />
          {v.runnable && (
            <div className="ag-small">
              The container runs one command and exits: <span className="ag-mono">info</span> by default, or{' '}
              <span className="ag-mono">run "request"</span>, <span className="ag-mono">chat</span> and <span className="ag-mono">ingest</span>. Mount a folder
              at <span className="ag-mono">/data/knowledge</span> for documents. To serve calls over HTTPS, publish the agent as an API endpoint in the Export
              center instead.
            </div>
          )}
        </div>
      </Panel>
      <Panel title="Dockerfile" padded={false}>
        <CodeView content={dockerfile.data.content} language="dockerfile" label="Dockerfile" maxHeight={420} />
      </Panel>
    </div>
  );
}

function EnvironmentStep({ agent, ship }: { agent: Agent; ship: ShipVersion }) {
  const capabilities = useCapabilities();
  const toast = useToast();
  const [saveError, setSaveError] = useState<unknown>(null);
  const v = ship.detail.data!;
  const number = ship.number!;
  const manifest = ship.manifest;
  const required = manifest?.requiredEnv ?? [];
  const optional = manifest?.optionalEnv ?? [];
  const toolSecrets = manifest?.toolSecrets ?? requiredSecretNames(v.spec, capabilities.tools);
  const template = envTemplate(`${v.spec.name} version ${number}`, [
    { heading: 'Model connection (required)', names: required },
    { heading: 'Model connection (optional)', names: optional },
    { heading: "Secrets required by this agent's tools", names: toolSecrets },
  ]);
  const filename = `${v.spec.name}-v${number}.env.template`;
  const save = async () => {
    setSaveError(null);
    try {
      await fs.saveFile(filename, new TextEncoder().encode(template), 'text/plain');
      toast(`Downloaded ${filename}`);
    } catch (e) {
      setSaveError(e);
    }
  };
  const rows: { name: string; kind: string; where: ReactNode }[] = [
    ...required.map((name) => ({ name, kind: 'required', where: 'Set it where the container runs.' as ReactNode })),
    ...optional.map((name) => ({ name, kind: 'optional', where: 'Only if your endpoint needs it.' as ReactNode })),
    ...toolSecrets
      .filter((name) => !required.includes(name) && !optional.includes(name))
      .map((name) => ({
        name,
        kind: 'tool secret',
        where: agent.secrets_set.includes(name) ? (
          <>
            <Pill variant="ok">stored on this server</Pill> Not exported: set it again where the container runs.
          </>
        ) : (
          <>
            <Pill variant="warn">not set here</Pill> Set it where the container runs.
          </>
        ),
      })),
  ];

  return (
    <div className="ag-ship-grid">
      <Panel title="Environment variables">
        {!manifest && !v.runnable && (
          <div className="ag-small" style={{ marginBottom: 12 }}>
            This {v.spec.framework} version has no manifest; its README lists the variables its framework reads. Tool secrets are shown below.
          </div>
        )}
        {rows.length === 0 ? (
          <div className="ag-small">This version lists no environment variables.</div>
        ) : (
          <div className="ag-stack" style={{ gap: 12 }}>
            {rows.map((row) => (
              <div key={row.name} className="ag-row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="ag-mono" style={{ fontSize: 13, minWidth: 180 }}>{row.name}</span>
                <Pill variant={row.kind === 'required' ? 'warn' : 'default'}>{row.kind}</Pill>
                <span className="ag-small" style={{ flex: '1 1 220px' }}>{row.where}</span>
              </div>
            ))}
          </div>
        )}
        <div className="ag-small" style={{ marginTop: 14 }}>
          Values are never shown, exported or put into the image. Pass them at run time, for example with{' '}
          <span className="ag-mono">docker run --env-file .env</span>.
        </div>
      </Panel>
      <Panel
        title=".env template"
        actions={
          <Button size="sm" variant="ghost" onClick={() => void save()}>
            <Icon name="download" size={13} /> Download
          </Button>
        }
      >
        <div className="ag-stack" style={{ gap: 10 }}>
          <CodeView content={template} language="text" label=".env template" maxHeight={320} />
          <div className="ag-small">Names only. Fill in the values on your machine and never commit the file.</div>
          <InlineError error={saveError} />
        </div>
      </Panel>
    </div>
  );
}

function BuildStep({ agent, ship, hasDockerfile }: { agent: Agent; ship: ShipVersion; hasDockerfile: boolean }) {
  const capabilities = useCapabilities();
  const download = useVerifiedDownload(agent.id);
  const v = ship.detail.data!;
  const number = ship.number!;
  const archive = `${v.spec.name}-v${number}.zip`;
  return (
    <div className="ag-ship-grid">
      <Panel title="Build on this server">
        <div className="ag-stack" style={{ gap: 12 }}>
          <div className="ag-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <Button size="sm" variant="primary" disabled title={capabilities.container_builds.reason ?? undefined}>
              <Icon name="cube" size={13} /> Build image
            </Button>
            <Pill>not available</Pill>
          </div>
          <div className="ag-small">{capabilities.container_builds.reason}</div>
          <div className="ag-small">No build has run, so there are no build logs, image digests or scan results to show.</div>
        </div>
      </Panel>
      <Panel title="Build it yourself">
        <div className="ag-stack" style={{ gap: 12 }}>
          <div className="ag-small">
            The build context is the project archive of version {number}: the Dockerfile, source, tests and pinned constraints, with no secrets.
          </div>
          <div>
            <Button
              size="sm"
              variant="primary"
              disabled={download.busy}
              onClick={() => void download.run({ version: number, format: 'zip', expectedHash: v.spec_hash })}
            >
              <Icon name="download" size={13} /> {download.busy ? 'Preparing…' : `Download ${archive}`}
            </Button>
          </div>
          <InlineError error={download.error} />
          {download.last && <DownloadResult record={download.last} />}
          {hasDockerfile ? (
            <CodeCommands title="Build and run with Docker" note="Run these where Docker is installed. The image is built on your machine, not here.">
              {dockerCommands({ archive, root: v.spec.name, version: number, runnable: v.runnable })}
            </CodeCommands>
          ) : (
            <Notice tone="warn">This version has no Dockerfile, so there are no build commands to give. Add one to the downloaded project yourself.</Notice>
          )}
        </div>
      </Panel>
    </div>
  );
}

function PublishStep({ ship, hasDockerfile }: { ship: ShipVersion; hasDockerfile: boolean }) {
  const capabilities = useCapabilities();
  const registry = capabilities.publish_targets.find((t) => t.id === 'docker_registry');
  const v = ship.detail.data!;
  const number = ship.number!;
  const local = imageTag(v.spec.name, number);
  const [ref, setRef] = useState('');
  const problems = imageRefProblems(ref);
  return (
    <div className="ag-ship-grid">
      <Panel title="Push from this server">
        <div className="ag-stack" style={{ gap: 12 }}>
          <div className="ag-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <Button size="sm" variant="primary" disabled title={registry?.reason ?? undefined}>
              <Icon name="upload" size={13} /> Push to registry
            </Button>
            <Pill>not available</Pill>
          </div>
          <div className="ag-small">{registry?.reason}</div>
          <div className="ag-small">No registry credentials are stored on this server.</div>
        </div>
      </Panel>
      <Panel title="Push it yourself">
        {hasDockerfile ? (
          <div className="ag-stack" style={{ gap: 12 }}>
            <Field label="Image reference" htmlFor="image-ref" error={ref ? problems[0] : undefined} hint="Registry, namespace, name and tag, in lower case.">
              <Input id="image-ref" value={ref} onChange={(e) => setRef(e.target.value.trim())} placeholder={`ghcr.io/you/${v.spec.name}:v${number}`} autoComplete="off" />
            </Field>
            {ref && problems.length === 0 ? (
              <CodeCommands
                title="Tag and push"
                note={`After building ${local} (step 3). docker login asks for your registry credentials; they stay on your machine.`}
              >
                {registryCommands(local, ref)}
              </CodeCommands>
            ) : (
              <div className="ag-small">Enter an image reference to see the commands.</div>
            )}
          </div>
        ) : (
          <div className="ag-small">This version has no Dockerfile, so there is no image to push.</div>
        )}
      </Panel>
    </div>
  );
}

function PublishedStep({ agent, ship, hasDockerfile }: { agent: Agent; ship: ShipVersion; hasDockerfile: boolean }) {
  const number = ship.number!;
  return (
    <div className="ag-stack" style={{ gap: 16 }}>
      <Panel title={`Version ${number}`}>
        <ol className="ag-ladder" aria-label="Container status">
          <li data-done="true">
            <div className="ag-ladder-name">Generated</div>
            <div className="ag-ladder-state">{hasDockerfile ? `Project and Dockerfile stored as version ${number}` : `Source stored as version ${number}; no Dockerfile`}</div>
          </li>
          <li>
            <div className="ag-ladder-name">Built</div>
            <div className="ag-ladder-state">Not by this server</div>
          </li>
          <li>
            <div className="ag-ladder-name">Pushed</div>
            <div className="ag-ladder-state">Not by this server</div>
          </li>
          <li>
            <div className="ag-ladder-name">Deployed</div>
            <div className="ag-ladder-state">Not by this server</div>
          </li>
          <li>
            <div className="ag-ladder-name">Verified</div>
            <div className="ag-ladder-state">Not checked by this server</div>
          </li>
        </ol>
      </Panel>
      <Notice>
        This server does not track images you build or deploy elsewhere, so it shows no container as running. For an agent this server runs and you can call,
        publish it as an API endpoint.{' '}
        <Link to={`${destinationPath(destination('export'), agent.id)}?target=api`} className="ag-link">
          Open the API endpoint wizard
        </Link>{' '}
        or follow its runs in{' '}
        <Link to={projectPath(agent.id, 'activity')} className="ag-link">
          Activity
        </Link>
        .
      </Notice>
    </div>
  );
}
