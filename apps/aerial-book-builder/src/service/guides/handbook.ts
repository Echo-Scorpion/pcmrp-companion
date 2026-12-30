import type { UserAccessResponse } from '../generated/types.gen';
import { canPreparePurchases } from '../userAccess';
import type { Guide } from './guide';
import { everyday } from './handbookEveryday';
import { engineering } from './handbookEngineering';
import { followup } from './handbookFollowup';
import { production } from './handbookProduction';
import { purchasing } from './handbookPurchasing';
import { shop } from './handbookShop';
import { workflows } from './handbookWorkflows';

export const goals = {
  start: ['Learn the basics', 'New employees'],
  stock: ['Find parts and check stock', 'Inventory and Stores'],
  sell: ['Enter a customer order', 'Sales and order entry'],
  plan: ['Plan a build and print the work', 'Planners and production'],
  design: ['Check or change a design', 'Engineering'],
  buy: ['Compare prices and buy parts', 'Buyers and approvers'],
  receive: ['Receive, inspect and return parts', 'Receiving and inspection'],
  floor: ['Run a job on the floor', 'Operators and supervisors'],
  quality: ['Control instructions and training', 'Quality and team leads'],
  setup: ['Set up a desk or a team', 'Employees and administrators'],
} as const;

export type Goal = keyof typeof goals;

// Attach every chapter to a real task. Its screen, access and quick lesson link
// all come from the same place, including when a system is turned off.
export type Chapter = {
  // Several examples may lead to the same screen or video. Retain the
  // original progress keys for chapters that shipped with a single lesson.
  id?: string;
  lesson: string;
  goal: Goal;
  supervisor?: true;
  additional?: 'documents' | 'prepare_purchases' | 'administrator';
  title: string;
  summary: string;
  example: string;
  steps: Guide['steps'];
  outcome: string;
  fix: readonly [problem: string, remedy: string];
  words: readonly string[];
  see: readonly string[];
  terms?: string;
};

export type HandbookGuide = Guide & { chapter: Chapter };
export const chapters: readonly Chapter[] = [
  ...everyday,
  ...production,
  ...engineering,
  ...purchasing,
  ...shop,
  ...workflows,
  ...followup,
];

export function handbookFor(
  byId: ReadonlyMap<string, Guide>,
  access: UserAccessResponse | null = null,
): HandbookGuide[] {
  return chapters.flatMap((chapter) => {
    const { lesson, goal, title, summary, steps, outcome, example, fix, words, see } = chapter;
    const guide = byId.get(lesson);
    if (!guide) return [];
    if (
      chapter.additional === 'documents' &&
      (!byId.has('overview-documents') || !access?.systems?.enabled.includes('documents'))
    )
      return [];
    if (
      chapter.additional === 'prepare_purchases' &&
      (!(access?.role === 'Administrator' || access?.permissions.purchasing) ||
        !canPreparePurchases(access, access))
    )
      return [];
    if (chapter.additional === 'administrator' && access?.role !== 'Administrator') return [];
    return [
      {
        id: 'handbook-' + (chapter.id ?? lesson),
        page: guide.page,
        title,
        summary,
        steps,
        outcome,
        chapter,
        terms: [
          chapter.terms,
          ...goals[goal],
          ...words,
          'example walkthrough manual handbook',
        ].join(' '),
        tip: [example, ...fix].join(' '),
        related: [lesson, ...see].filter((id) => byId.has(id)),
      },
    ];
  });
}
