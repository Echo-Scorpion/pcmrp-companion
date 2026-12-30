import { describe, expect, it } from 'vitest';
import { findGuides, indexGuides } from './guideSearch';
import { guides } from './library';
import { recoveryTopics } from './recovery';

const questions = [
  ['Can I get rid of an old report?', 'report-history'],
  ['The aerial is still a part. Why is it missing from MRP?', 'net-demand'],
  ['Find a part by a few words in the description', 'find-part'],
  ['Who can I let change a part type?', 'permissions'],
  ['Who approves purchase orders while I am away?', 'buyer-task-substitute'],
  ['Does an approved PO count as incoming stock?', 'po-approve'],
  ['Save my list as a spreadsheet', 'export-excel'],
  ['I lost the reply after approving an ECN', 'release-status'],
  ['The screen froze when I sent my E.C.N.', 'release-status'],
  ['Which jobs are assigned to me?', 'use-dispatch'],
  ['Where do I clock in for a job?', 'use-dispatch'],
  ['How do I pause my job for lunch?', 'use-dispatch'],
  ['Who is trained on this station?', 'overview-skills'],
  ['How much is left to pick?', 'use-picking'],
  ['Can I print a list of parts to pull?', 'paper-picking'],
  ['When can this job be ready?', 'use-planning'],
  ['How do I sign off the inspection?', 'use-forms'],
  ['How long do we wait for a supplier to deliver?', 'use-lead-times'],
  ['How is the lead time calculated?', 'use-lead-times'],
  ['Receive part of an order today and the rest later', 'po-receive'],
  ['The connection dropped during save', 'connection'],
  ['Which version of Companion am I using?', 'updates'],
  ['I need to know where this part is used', 'stock-detail'],
  ['I want to replace the Spanish decals for just one serial', 'copy-branch'],
  ['How do I change English decals to Spanish without a serial?', 'duplicate-bom'],
  ['A copy with no serial link', 'duplicate-bom'],
  ['Copy the BOM, not linked to a serial number', 'duplicate-bom'],
  ['Spanish decals in a shared subassembly', 'bomcopy-task-shared-positions'],
  ['Replace decals on only the second panel', 'bomcopy-task-shared-positions'],
  ['Change freight after receiving', 'po-charges'],
  ['Why is confirmed freight read only?', 'po-charges'],
  ["I can't edit the freight on this PO", 'po-charges'],
  ['What is the difference between a replacement and a credit?', 'supplier-credit'],
  ['P/O status', 'po-delivery'],
  ['How do I turn on My Work?', 'rollout-systems'],
  ['How do I enable Pick Lists?', 'rollout-systems'],
  ['Where do I see my assigned work orders?', 'use-dispatch'],
  ['Undo a pick', 'return-picked-parts'],
  ['How do I fill out a check sheet?', 'use-forms'],
  ['Why are my items not showing on the MRP?', 'net-demand'],
  ['I need to duplicate a BOM and edit the parts', 'duplicate-bom'],
  ['Where do I see who is trained?', 'overview-skills'],
  ['How do I change a published drawing for one serial number?', 'drawings'],
  ['Which drawing goes with this serial number?', 'drawings'],
  ['The shipping charge is on both receipts', 'po-receive'],
  ['Is freight due on our second receipt?', 'po-receive'],
  ['How do I log scrap on my job?', 'use-dispatch'],
  ['What if I get disconnected when I save?', 'connection'],
  ['How do I see where the PO landed after I approved it?', 'po-approve'],
  ['How do I make a new SOP?', 'setup-procedures'],
  ['How do I make a Kanban card?', 'setup-kanban'],
  ['Can I get another label for a damaged bin?', 'setup-kanban'],
  ['I picked too many parts for the job', 'return-picked-parts'],
  ['How many parts do I still need to pick?', 'use-picking'],
  ['How do I add a sales order?', 'new-sales'],
  ['What about scheduled releases on a blanket order?', 'blanket-sales'],
  ['How do I print a new label for this bin?', 'setup-kanban'],
  ['How do I write a new work instruction?', 'setup-procedures'],
  ['Upload a document and approve the drawing', 'upload-document'],
  ['I need to design a new inspection form', 'design-form'],
  ['Issue an inspection form for a job', 'design-form'],
  ['How do I enter an S/O?', 'new-sales'],
  ['How do I move unused picks back to stock?', 'return-picked-parts'],
  ['How do I report scrap on my job?', 'use-dispatch'],
  ['Only one release is scheduled for a blanket sales order', 'blanket-sales'],
  ['What can I do with a PO when only half the shipment shows up?', 'po-receive'],
  ['How many parts to pick?', 'use-picking'],
  ['I pulled too many. Can I put them back?', 'return-picked-parts'],
  ['How long did it actually take to build this part?', 'build-lead-times'],
  ['How long did that job take?', 'build-lead-times'],
  ['Actual time to make the assembly', 'build-lead-times'],
  ['Who needs to sign off on a new BOM?', 'approve-ecn'],
  ['Where can I approve BOM changes?', 'approve-ecn'],
  ["We have enough on order but it's getting here late", 'delivery-risk'],
  ['Stock will arrive too late for the build', 'delivery-risk'],
  ['Why do I need 39 when I am only short four?', 'net-demand'],
  ['Why make more than the shortage?', 'net-demand'],
  ['Is there enough to start a build?', 'production-task-trace-demand'],
  ['Can I print my book with a warning?', 'books-task-readiness'],
  ['I need to replace a part in every BOM', 'bulk-replace'],
  ['Replace one part across all assemblies', 'bulk-replace'],
  ['How do I make a new part?', 'parts'],
  ['Create a new part type', 'part-types'],
  ['How do I know this is the latest drawing?', 'vault-task-saved-copies'],
  ['Verify the newest drawing', 'vault-task-saved-copies'],
  ['My inventory is blank', 'connection'],
  ['Where can I see what I need to work on?', 'use-dispatch'],
  ['What am I working on today?', 'use-dispatch'],
  ['I took too many parts off the shelf', 'return-picked-parts'],
  ['I took extra parts', 'return-picked-parts'],
  ['Where do I see work instructions for my job?', 'use-procedures'],
  ['Read the instructions at my station', 'use-procedures'],
  ['How can I make a job checklist?', 'design-form'],
  ['Which jobs use this same machine?', 'use-planning'],
  ['Two jobs on one work center', 'use-planning'],
  ['Can we get quotes from two different vendors?', 'multi-quote'],
  ['Where is the rest of this shipment?', 'po-receive'],
  ['How do I update a supplier delivery date?', 'po-change'],
  ['Who can approve a PO?', 'purchase-permissions'],
  ['How can I give someone permission to approve purchase orders?', 'purchase-permissions'],
  ['Why is my inventory empty?', 'connection'],
  ['Reprint a Work Order', 'packet-print'],
  ['Where can I add a new part number?', 'parts'],
  ['Can I change an item across several bills of material?', 'bulk-replace'],
  ['Why is a part short if we already have it coming in?', 'net-demand'],
  ['How do I tell the system a shipment came up short?', 'receipts-task-short-delivery'],
  ['Where do I find a procedure for this operation?', 'use-procedures'],
  ['How can I store an approved drawing?', 'upload-document'],
  ['Can I place a PO without a quote?', 'po-draft'],
  ['Who approved this PO?', 'buyer-task-order-trace'],
  ['The system wants to buy a full pack', 'supplier-terms'],
  ['The lead time looks wrong for our weld job', 'build-lead-times'],
  ['Where did my saved book go?', 'books-task-compare'],
  ['Where do I find all the parts in my book?', 'book-components'],
  ['How can I put one more weld order in my book?', 'book-components'],
  ['How do I change a part on the BOM to a different part number?', 'edit-bom'],
  ['Will my BOM change affect a purchase order?', 'bomreview-task-purchasing'],
  ['Put this job on hold', 'use-dispatch'],
  ['Can I see a work instruction before starting?', 'use-procedures'],
  ['Print pull cards for the shop', 'setup-kanban'],
  ['How do I update my training record?', 'use-skills'],
  ['How do I know my drawing is up to date?', 'vault-task-saved-copies'],
  ['How do I get back to my search without starting over?', 'quick-access'],
  ['What if the backup is old?', 'recovery-task-handoff'],
  ['Can I turn a section off after trying it?', 'rollout-systems'],
  ['Can I use the help if I’m not connected?', 'learn-help'],
  ['Why is there freight again after the first shipment?', 'freight-compare'],
] as const;

describe.each([true, false])('Shop questions with caption indexing %s', (captions) => {
  const index = indexGuides(guides, { captions });
  it('recognizes every displayed title without needing a current page', () => {
    const missing = guides.filter((guide) => findGuides(index, guide.title)[0]?.id !== guide.id);
    expect(missing.map((guide) => guide.title)).toEqual([]);
  }, 10_000);
  it.each(questions)('puts the matching task first for “%s”', (query, id) => {
    expect(findGuides(index, query)[0]?.id).toBe(id);
  });
});

it('keeps an unrelated task out of results for a named, unavailable system', () => {
  const index = indexGuides(guides.filter((guide) => guide.page !== 'procedures'));
  expect(
    findGuides(index, 'How do I make a new SOP?').some((guide) => guide.id === 'book-start'),
  ).toBe(false);
});

it('leaves personal job questions unanswered when My Work is hidden', () => {
  const index = indexGuides(guides.filter((guide) => guide.page !== 'dispatch'));
  expect(findGuides(index, 'clock in for lunch on my assigned job')).toEqual([]);
});

// A symptom points at one step. It can share a lesson with another,
// unrelated symptom, but must never inherit the other step's search terms.
describe('Recovery search', () => {
  const index = indexGuides(
    recoveryTopics.map((recovery) => {
      const guide = guides.find((item) => item.id === recovery.guide)!;
      return {
        ...guide,
        recovery,
        title: recovery.issue,
        summary: recovery.step,
        terms: recovery.button,
        steps: guide.steps.filter(([heading]) => heading === recovery.step),
        outcome: '',
        warning: '',
        tip: '',
      };
    }),
    { captions: false },
  );

  it('distinguishes a missed release reply from a revision conflict', () => {
    const questions = findGuides(index, 'My ECN froze when I sent it').map((item) => item.title);
    expect(questions).toContain('An ECN release is unconfirmed');
    expect(questions).not.toContain('An ECN conflicts with the current revision');
    expect(findGuides(index, 'ECN revision conflict')[0].title).toBe(
      'An ECN conflicts with the current revision',
    );
  });

  it('leads the buyer to freight after receiving without opening a new order', () => {
    const [hit] = findGuides(index, 'Why is my PO freight locked?');
    expect(hit?.recovery?.step).toBe('Check freight after receiving');
  });

  it('keeps a normal job lookup out of the blocked job recovery step', () => {
    expect(findGuides(index, 'jobs assigned to me today').map((item) => item.title)).not.toContain(
      'Work has stopped for a missing part',
    );
  });
});
