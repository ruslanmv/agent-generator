// Account settings API: preferences, personal templates, workspace export, privacy facts
// and (administrators only) the audit log. Types come from the generated schema.

import { download, request } from './client';
import type { components } from './schema';

type S = components['schemas'];

export type PreferencesInput = S['Preferences'];
export type PreferencesOut = S['PreferencesOut'];
export type NewAgentDefaults = S['NewAgentDefaults'];
export type UiPreferences = S['UiPreferences'];
export type ShortcutPreferences = S['ShortcutPreferences'];
export type FrameworkId = S['FrameworkChoice'];

export type PersonalTemplate = S['PersonalTemplateOut'];
export type PersonalTemplateDetail = S['PersonalTemplateDetailOut'];
export type PersonalTemplateInput = S['PersonalTemplateIn'];
export type PersonalTemplatePatch = S['PersonalTemplatePatch'];

export type Privacy = S['PrivacyOut'];
export type Recording = S['RecordingOut'];
export type AuditRecord = S['AuditOut'];

export type AuditStatusClass = '2xx' | '3xx' | '4xx' | '5xx';

export interface AuditFilters {
  method?: string;
  path?: string;
  actor?: string;
  status?: AuditStatusClass;
  limit?: number;
  afterId?: string;
}

const v1 = '/api/v1';
const enc = encodeURIComponent;

export const preferences = {
  get: () => request<PreferencesOut>(`${v1}/preferences`),
  put: (body: PreferencesInput) => request<PreferencesOut>(`${v1}/preferences`, { method: 'PUT', body }),
};

export const personalTemplates = {
  list: () => request<PersonalTemplate[]>(`${v1}/personal-templates`),
  get: (id: string) => request<PersonalTemplateDetail>(`${v1}/personal-templates/${enc(id)}`),
  create: (body: PersonalTemplateInput) => request<PersonalTemplateDetail>(`${v1}/personal-templates`, { body }),
  update: (id: string, body: PersonalTemplatePatch) =>
    request<PersonalTemplate>(`${v1}/personal-templates/${enc(id)}`, { method: 'PATCH', body }),
  remove: (id: string) => request<void>(`${v1}/personal-templates/${enc(id)}`, { method: 'DELETE' }),
};

export const accountData = {
  /** The whole workspace as one JSON document (a file download). */
  export: (includeKnowledge = false) =>
    download(`${v1}/account/export`, { include_knowledge: includeKnowledge ? 'true' : undefined }),
  privacy: () => request<Privacy>(`${v1}/account/privacy`),
};

export const audit = {
  list: (filters: AuditFilters = {}) =>
    request<AuditRecord[]>(`${v1}/admin/audit`, {
      query: {
        method: filters.method || undefined,
        path: filters.path || undefined,
        actor: filters.actor || undefined,
        status: filters.status,
        limit: filters.limit ?? 100,
        after_id: filters.afterId,
      },
    }),
};
