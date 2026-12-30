import { workflowLabels } from '../workspacePages';

export const sections = {
  basics: 'Getting started',
  ...workflowLabels,
} as const;
export type GuidePage = keyof typeof sections;
export type GuideCourse = {
  /** Each marker points to the first zero-based cue in the recording. */
  chapters: readonly { title: string; cue: number }[];
  practice: string;
  check: string;
  needs?: readonly string[];
};
export type Guide = {
  id: string;
  course?: GuideCourse;
  supervisor?: true;
  kind?: 'overview';
  page: GuidePage;
  title: string;
  summary: string;
  /** Increment only when the task changes. Earlier completions remain available for review. */
  revision?: { number: number; step: string; note: string };
  /** Search terms employees use when they do not know the name of the control. */
  terms: string;
  steps: readonly (readonly [action: string, detail: string])[];
  outcome: string;
  warning?: string;
  tip?: string;
  related?: readonly string[];
};
