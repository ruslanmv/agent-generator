// API calls and types for the Ship workspaces (Export center, Runtime, files and versions).

import { download, request } from './client';
import type { components } from './schema';
import type { Publish } from './types';

type S = components['schemas'];

export type ExportFormat = S['ExportFormatOut'];
export type ExportFormatId = ExportFormat['id'];
export type ContainerBuilds = S['ContainerBuildsOut'];
export type FrameworkCapability = S['FrameworkOut'];

const v1 = '/api/v1';
const enc = encodeURIComponent;

export interface ExportOptions {
  version?: number;
  format?: ExportFormatId;
  includeKnowledge?: boolean;
  /** Licence id for the Space front matter (hf_space only). */
  license?: string;
}

export const ship = {
  /** Which download formats a version supports, and why not. */
  formats: (agentId: string, version?: number) =>
    request<ExportFormat[]>(`${v1}/agents/${enc(agentId)}/export/formats`, { query: { version } }),
  /** Download a version in a format. The response carries X-Agent-Spec-Hash. */
  exportFile: (agentId: string, opts: ExportOptions = {}) =>
    download(`${v1}/agents/${enc(agentId)}/export`, {
      version: opts.version,
      format: opts.format && opts.format !== 'zip' ? opts.format : undefined,
      include_knowledge: opts.includeKnowledge ? 'true' : undefined,
      license: opts.license || undefined,
    }),
  /** Publish as an API endpoint pinned to `version` (default: current). Issues a new key. */
  publish: (agentId: string, version?: number) =>
    request<Publish>(`${v1}/agents/${enc(agentId)}/publish`, { method: 'POST', query: { version } }),
};
