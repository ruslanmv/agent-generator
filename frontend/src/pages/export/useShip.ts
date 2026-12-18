// State shared by the Export center and the Runtime workspace: which version is pinned
// (kept in the address as ?version=N), its detail, files and manifest, and verified
// downloads (the server's spec hash compared with the version, plus the file's SHA-256).

import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { agents } from '@/api/endpoints';
import { ship, type ExportFormatId, type ExportOptions } from '@/api/ship';
import type { Agent } from '@/api/types';
import { useToast } from '@/components/ui/Toast';
import { fs } from '@/lib/platform';
import { checkSpecHash, parseManifest, sha256Hex, type HashCheck } from '@/lib/ship';
import { useAction, useAsync } from '@/lib/useAsync';

export function useShipVersion(agent: Agent) {
  const [params, setParams] = useSearchParams();
  const versions = useAsync(() => agents.versions(agent.id), [agent.id, agent.version]);
  const requested = Number(params.get('version')) || null;
  const valid = requested !== null && (versions.data ? versions.data.some((v) => v.number === requested) : true);
  const number = (valid ? requested : null) ?? agent.version ?? null;

  const detail = useAsync(() => (number ? agents.version(agent.id, number) : Promise.resolve(null)), [agent.id, number]);
  const files = useAsync(() => (number ? agents.files(agent.id, number) : Promise.resolve(null)), [agent.id, number]);
  const hasManifest = Boolean(files.data?.some((f) => f.path === 'agent.manifest.json'));
  const manifestText = useAsync(
    () => (number && hasManifest ? agents.file(agent.id, 'agent.manifest.json', number).then((f) => f.content) : Promise.resolve(null)),
    [agent.id, number, hasManifest],
  );
  const manifest = useMemo(() => parseManifest(manifestText.data), [manifestText.data]);

  const setNumber = (n: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (n === agent.version) next.delete('version');
        else next.set('version', String(n));
        return next;
      },
      { replace: true },
    );

  /** Follow the current version again (after a change created a new one). */
  const showCurrent = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('version');
        return next;
      },
      { replace: true },
    );

  return {
    versions,
    number,
    detail,
    files,
    manifest,
    setNumber,
    showCurrent,
    isCurrent: number !== null && number === agent.version,
    root: detail.data?.spec.name ?? 'agent',
  };
}

export type ShipVersion = ReturnType<typeof useShipVersion>;

export interface DownloadRecord {
  filename: string;
  size: number;
  version: number;
  format: ExportFormatId;
  /** SHA-256 of the downloaded bytes (null where Web Crypto is unavailable). */
  sha256: string | null;
  check: HashCheck;
  /** Where a native shell saved it (null in the browser, which uses its download folder). */
  savedTo: string | null;
}

export function useVerifiedDownload(agentId: string) {
  const toast = useToast();
  const [last, setLast] = useState<DownloadRecord | null>(null);
  const action = useAction(async (opts: ExportOptions & { version: number; format: ExportFormatId; expectedHash: string }) => {
    setLast(null);
    const file = await ship.exportFile(agentId, opts);
    const check = checkSpecHash(opts.expectedHash, file.headers.get('X-Agent-Spec-Hash'));
    const sha256 = await sha256Hex(file.bytes);
    const mime = file.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream';
    const savedTo = await fs.saveFile(file.filename, file.bytes, mime);
    const record: DownloadRecord = {
      filename: file.filename,
      size: file.bytes.byteLength,
      version: opts.version,
      format: opts.format,
      sha256,
      check,
      savedTo,
    };
    setLast(record);
    toast(`Downloaded ${file.filename}`);
    return record;
  });
  return { ...action, last };
}

export type ExportTab = 'download' | 'preview' | 'api' | 'huggingface' | 'watsonx' | 'targets';
const EXPORT_TABS: readonly ExportTab[] = ['download', 'preview', 'api', 'huggingface', 'watsonx', 'targets'];

/** The Export center's open section, kept in the address as ?target= (version is kept). */
export function useExportTab(): [ExportTab, (tab: ExportTab) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get('target');
  const tab = EXPORT_TABS.find((t) => t === raw) ?? 'download';
  const setTab = (next: ExportTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === 'download') out.delete('target');
        else out.set('target', next);
        return out;
      });
  return [tab, setTab];
}
