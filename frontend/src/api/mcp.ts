// Draft review and approval: the human half of the MCP consent flow.
//
// An assistant connected over MCP can plan a draft but cannot create an agent from it.
// A signed-in person reviews the exact specification here and approves its hash; the
// server answers with a single-use, expiring reference the person gives back to the
// assistant. There is no way to approve from the assistant's side.

import { request } from './client';
import type { components } from './schema';

type S = components['schemas'];

export type Draft = S['DraftOut'];
export type DraftTool = S['DraftToolOut'];
export type DraftApproval = S['DraftApprovalOut'];

const enc = encodeURIComponent;

export const draftsApi = {
  get: (id: string) => request<Draft>(`/api/v1/drafts/${enc(id)}`),
  /** Approve exactly `specHash` — the hash shown on the review page. */
  approve: (id: string, specHash: string) =>
    request<DraftApproval>(`/api/v1/drafts/${enc(id)}/approve`, { body: { spec_hash: specHash } }),
};
