// Marketplace API: the server's built-in starter templates and, when the operator has
// connected one, the MatrixHub catalogue (read-only). The tool catalogue comes from
// `/capabilities` (useCapabilities().tools).

import { request } from './client';
import type { components } from './schema';

type S = components['schemas'];

export type StarterTemplate = S['TemplateOut'];
export type StarterTemplateDetail = S['TemplateDetailOut'];
export type HubAgent = S['MarketplaceAgent'];
export type CatalogTool = S['ToolOut'];

const v1 = '/api/v1';
const enc = encodeURIComponent;

export const marketplace = {
  templates: () => request<StarterTemplate[]>(`${v1}/templates`),
  template: (id: string) => request<StarterTemplateDetail>(`${v1}/templates/${enc(id)}`),
  hubAgents: (q?: string, framework?: string) =>
    request<HubAgent[]>(`${v1}/marketplace/agents`, { query: { q: q || undefined, framework: framework || undefined } }),
  hubAgent: (id: string) => request<HubAgent>(`${v1}/marketplace/agents/${enc(id)}`),
};
