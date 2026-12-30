import { sections, type Guide } from './guide';
import { courseFor, type CourseGuide } from './courseReader';
import { recoveryPhrases, shopPhrases } from './shopLanguage';
import type { RecoveryTopic } from './recovery';
import { recording, type Recording } from './recordings';
import { searchKey, searchText } from './searchText';

type SearchGuide = CourseGuide & { recovery?: RecoveryTopic };
export type GuideMatch = SearchGuide & {
  matchedChapter?: Recording['chapters'][number];
  matchedCue?: number;
  matchedStep?: string;
};

const stop = new Set(
  'a about an am and are be been being but by can cant cannot could do does doesnt dont for from get gets got had has have how i if in instead into is it its just me my of on only or our per please should still that the their them there these this to up use we were what when where which why with would you your wont isnt during did happened happens really using someone know want wants trying tried looks like'.split(
    ' ',
  ),
);

const synonyms = new Map<string, string>();
for (const words of [
  'overview overviews tour tours intro introduction beginner beginners basics',
  'walkthrough walkthroughs tutorial tutorials guide guides lesson lessons',
  'supplier suppliers vendor vendors',
  'price prices pricing',
  'quote quotes quotation quotations rfq rfqs',
  'order orders ordering',
  'part parts',
  'change changes changed changing edit editing update modify',
  'computer computers workstation workstations',
  'add create creating new',
  'copy copying duplicate duplicating clone',
  'save saved saving',
  'assembly assemblies',
  'drawing drawings',
  'search searching find lookup locate looking',
  'print printing printer printers',
  'jam jammed jamming jams',
  'count counts counted counting recount',
  'purchase purchasing buying buy',
  'type types classification classifications classify',
  'minimum min',
  'maximum max',
  'quantity quantities qty much',
  'decal decals',
  'report reports',
  'account accounts user users employee employees',
  'spreadsheet excel xlsx workbook',
  'stock inventory',
  'bom boms',
  'ecn ecns',
  'po pos',
  'return returned returning returns',
  'reject rejected rejection bad faulty defective damaged',
  'credit credits',
  'shipping freight',
  '10 ten',
  '2 two',
  'open reopen opening',
  'delete remove deleting',
  'assign assigned assignments assignment',
  'job jobs',
  'operation operations',
  'label labels',
  'card cards',
  'pick picks picking picked pull pulling pulled',
  'skill skills',
  'train trained training',
  'shift shifts',
  'procedure procedures sop sops',
  'clock clocking clocked',
  'break lunch lunchtime',
  'partial partially',
  'receive receiving received receipt receipts receives',
  'approval approvals approve approves approving approved',
  'let allow lets allowed grant granting',
  'permission permissions',
  'away absence absent vacation',
  'freeze froze freezes frozen freezing stuck hangs hanging',
  'drop dropped disconnect disconnected',
  'lost lose missed',
  'send sent submit submitted submitting',
  'calculate calculation calculates calculated calculating',
  'left remaining outstanding',
  'old stale outdated',
  'deliver delivers delivered delivery',
  'scan scanned scanning',
  'take took taken taking',
  'actual actually',
  'make making made',
  'build built building builds',
  'need needs needed',
  'warning warned warnings',
  'short shortage shortages',
  'instruction instructions',
  'machine machines',
  'latest newest newer recent',
  'arrive arriving arrived arrives',
  'date dates',
  'late delayed overdue',
  'promise promised promises',
  'component components',
  'review reviews reviewed reviewing',
  'everyone everybody',
  'book books',
  'system systems module modules',
  'section sections',
  'weld welding welds',
  'help support',
  'shipment shipments',
  'start starts started starting begin beginning',
  'work working',
]) {
  const forms = words.split(' ');
  for (const form of forms) synonyms.set(form, forms[0]);
}

function terms(text: string) {
  return searchText(text)
    .replace(/\bget(?:ting)? rid of\b/g, 'remove')
    .replace(/\bup[ -]to[ -]date\b/g, 'latest')
    .replace(
      /\b(?:not connected|no connection|without (?:the )?(?:network|internet))\b/g,
      'offline',
    )
    .replace(
      /\b(?:turn|switch)(?:ing)? (?:a |an |the |this |that |my )?(system|module|section) (off|on)\b/g,
      (_, subject, state) => (state === 'on' ? 'enable ' : 'disable ') + subject,
    )
    .replace(/\blead[ -]?times?\b/g, 'lead time')
    .replace(/\bsign[- ]?off\b/g, 'sign off')
    .replace(/\bset(?:ting)? up\b/g, 'setup')
    .replace(/\bmore than one\b/g, 'multiple')
    .replace(/\bcoming in\b/g, 'incoming')
    .replace(/\b(?:came|coming|comes) up short\b/g, 'short')
    .replace(/\bwho approved\b(?=.*\b(?:po|purchase order)\b)/g, 'approval history')
    .replace(/\bturn(?:ing)? (?:(?:it|this|that) )?on\b/g, 'enable')
    .replace(/\bturn(?:ing)? (?:(?:it|this|that) )?off\b/g, 'disable')
    .replace(/\bbill(?:s)? of materials?\b/g, 'bom')
    .replace(/\bpc[ /-]?mrp\b/g, 'pcmrp')
    .split(/[^a-z0-9]+/)
    .filter((term) => term && !stop.has(term));
}

function canonical(word: string) {
  return synonyms.get(word) ?? word;
}

export function indexGuides(guides: readonly SearchGuide[], { captions = true } = {}) {
  return guides.map((guide) => {
    const words = new Map<string, number>();
    function add(text: string, weight: number) {
      for (const term of terms(text)) {
        const base = synonyms.get(term);
        words.set(term, Math.max(words.get(term) ?? 0, weight));
        if (base) words.set(base, Math.max(words.get(base) ?? 0, weight));
      }
    }
    const phrases = guide.recovery
      ? recoveryPhrases.get(guide.recovery.key)
      : shopPhrases.get(guide.id.replace(/^handbook-/, ''));
    const cues = (phrases ?? []).map((phrase) => {
      add(phrase, 7);
      return [...new Set(terms(phrase).map(canonical))];
    });
    add(guide.title, 12);
    add(guide.terms, 9);
    add(guide.summary, 7);
    add(sections[guide.page], 5);
    const course = courseFor(guide);
    const chapters = course?.chapters.map(({ title, cue }) => {
      add(title, 9);
      return { cue, title: searchKey(title), key: ' ' + terms(title).join(' ') + ' ' };
    });
    if (course) {
      add(course.practice, 4);
      add(course.check, 2);
    }
    for (const [action, detail] of guide.steps) {
      add(action, 5);
      add(detail, 2);
    }
    add([guide.outcome, guide.warning, guide.tip].join(' '), 2);
    // A remembered sentence is useful even when its local video cannot play.
    // Keep isolated caption words below the task title and reviewed aliases.
    const transcript = captions
      ? (recording(guide.id)?.chapters ?? []).map((chapter) => {
          add(chapter.text, 2);
          return { chapter, phrase: ' ' + terms(chapter.text).join(' ') + ' ' };
        })
      : [];
    const headingKeys = new Map(
      guide.steps.map(([heading]) => [terms(heading).join(' '), heading]),
    );
    return {
      guide,
      // Keep the words that change the meaning of a warning ("can" vs
      // "cannot"). Only an exact reviewed label can redirect global search.
      recoveryKeys: guide.recovery
        ? new Set([guide.title, guide.summary, guide.terms, ...(phrases ?? [])].map(searchKey))
        : undefined,
      cues,
      words,
      transcript,
      chapters,
      headingKeys,
      sectionKey: terms(sections[guide.page]).join(' '),
      titleKey: terms(guide.title).join(' '),
    };
  });
}

// One missing, extra, replaced or transposed letter. Never autocorrect a short
// code like PO to SO. Avoid allocating an edit-distance matrix on each key.
export function near(a: string, b: string) {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) {
    return a.length < b.length ? a.slice(i) === b.slice(i + 1) : a.slice(i + 1) === b.slice(i);
  }
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2))
  );
}

function scoreTerm(words: Map<string, number>, query: string) {
  const base = synonyms.get(query) ?? query;
  let score = Math.max(words.get(query) ?? 0, words.get(base) ?? 0);
  if (query.length < 3 || score >= 9) return score;
  for (const [word, weight] of words) {
    if (word.startsWith(query)) score = Math.max(score, weight * 0.8);
    else if (near(word, query)) score = Math.max(score, weight * 0.6);
  }
  return score;
}

// Preserve an explicitly named subject even when common verbs and typos
// would otherwise promote an unrelated task from another department.
const subjects = new Set([
  'bom',
  'book',
  'ecn',
  'procedure',
  'po',
  'kanban',
  'vault',
  'drawing',
  'mrp',
  'skill',
]);

export function findGuides(
  index: ReturnType<typeof indexGuides>,
  query: string,
  current?: Guide['page'],
): GuideMatch[] {
  // Only a design request can use “no serial” to mean a reusable copy.
  // Keep actual serial references in unrelated searches and in transcripts.
  const input = searchText(query.slice(0, 160));
  const design =
    /\b(?:copy|duplicate|clone|bom|bill of materials|variant|design|assembly|aerial|decals?)\b/i.test(
      input,
    );
  const wordsInOrder = terms(
    design
      ? input.replace(
          /\b(?:without|no|not (?:linked|tied|assigned) to)[ -]+(?:(?:a|any|one) )?serial(?: number)?(?: link)?\b/gi,
          'reusable design',
        )
      : input,
  );
  const tokens = [...new Set(wordsInOrder)].slice(0, 12);
  if (!tokens.length) return query.trim() ? [] : index.map(({ guide }) => guide);
  const overview = tokens.some((term) => synonyms.get(term) === 'overview');
  const queryWords = new Set(tokens.map(canonical));
  // A schedule may mention the local clock and a task may mention a job.
  // Only an actual timekeeping lesson should answer requests to clock in or out.
  const clockAction =
    /\bclock(?:ing|ed)?[ -]+(?:in|out)\b/i.test(input) &&
    ['break', 'operation', 'job', 'shift'].some((word) => queryWords.has(word));
  const requestedSubjects = [...queryWords].filter((word) => subjects.has(word));
  const question = wordsInOrder.join(' ');
  const heading = searchKey(input);
  // On the Recovery shelf, a full symptom (even without filler words)
  // must not offer a conflicting action from a different step of the guide.
  const exact = index.filter(({ guide, titleKey }) => guide.recovery && titleKey === question);
  if (exact.length) return exact.map(({ guide }) => guide);
  const phrase = tokens.length >= 3 ? ' ' + question + ' ' : '';
  const requestedSection = overview
    ? wordsInOrder.filter((word) => synonyms.get(word) !== 'overview').join(' ')
    : '';
  return index
    .filter(({ words }) => !clockAction || (words.get('clock') ?? 0) >= 5)
    .filter(
      ({ words }) => !requestedSubjects.length || requestedSubjects.some((word) => words.has(word)),
    )
    .map(({ guide, cues, words, transcript, chapters, headingKeys, sectionKey, titleKey }) => {
      const scores = tokens.map((term) => scoreTerm(words, term));
      const matches = scores.filter(Boolean).length;
      // Give credit for the combination in either word order, never for a
      // single generic word. Prefer the most specific complete cue (for example,
      // an approver who is away). Multiple overlapping aliases count only once.
      const cue = cues.reduce(
        (best, key) =>
          key.length > best && key.length > 1 && key.every((word) => queryWords.has(word))
            ? key.length
            : best,
        0,
      );
      const matchedCue =
        chapters?.find(({ title }) => title === heading)?.cue ??
        (tokens.length >= 2
          ? chapters?.find(({ key }) => key.includes(' ' + question + ' '))?.cue
          : undefined);
      const matchedChapter =
        matchedCue !== undefined
          ? recording(guide.id)?.chapters[matchedCue]
          : phrase
            ? transcript.find((line) => line.phrase.includes(phrase))?.chapter
            : undefined;
      const matchedStep =
        tokens.length >= 2 && titleKey !== question ? headingKeys.get(question) : undefined;
      const rank =
        scores.reduce((sum, n) => sum + n, 0) +
        matches * 8 +
        (current === guide.page ? 2 : 0) +
        (cue && !overview ? 25 + Math.min(cue - 2, 2) * 11 : 0) +
        // A named tour or exact task should outrank incidental mentions on another page.
        (overview && guide.kind === 'overview' && sectionKey === requestedSection ? 45 : 0) +
        (titleKey === question ? 36 : 0) +
        (tokens.length >= 2 && headingKeys.has(question) ? 21 : 0) +
        (matchedChapter || matchedCue !== undefined ? 24 : 0) +
        (chapters && titleKey !== question && matchedCue === undefined ? -10 : 0) +
        (guide.kind === 'overview' ? (overview ? 18 : -6) : 0);
      const result =
        matchedChapter || matchedStep || matchedCue !== undefined
          ? { ...guide, matchedChapter, matchedCue, matchedStep }
          : guide;
      return { guide: result, matches, cue, rank };
    })
    .filter(({ matches, cue }) => matches >= Math.ceil(tokens.length * (cue ? 0.5 : 0.65)))
    .sort((a, b) => b.rank - a.rank)
    .map(({ guide }) => guide);
}
