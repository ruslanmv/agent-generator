// Studio support endpoints: framework catalogue and generation preview.

import { request } from './client';
import type { components } from './schema';
import type { Spec } from './types';

type S = components['schemas'];

export type FrameworkCatalogue = S['FrameworksOut'];
export type FrameworkEntry = S['FrameworkEntry'];
export type PatternEntry = S['PatternEntry'];
export type Preview = S['PreviewOut'];
export type PreviewFile = S['PreviewFileOut'];
export type PreviewCheck = S['PreviewCheckOut'];

const v1 = '/api/v1';

export const studio = {
  frameworks: () => request<FrameworkCatalogue>(`${v1}/frameworks`),
  /** Generate the project for a specification without saving anything. */
  preview: (spec: Spec) => request<Preview>(`${v1}/agents/preview`, { body: { spec } }),
};
