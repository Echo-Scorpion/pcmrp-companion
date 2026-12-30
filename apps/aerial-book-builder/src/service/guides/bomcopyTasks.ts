import type { Guide } from './guide';

export const bomcopyTasks = [
  {
    id: 'bomcopy-task-build-date',
    page: 'bom-editor',
    title: 'Check which BOM revision applies on a build date',
    summary:
      'Compare the captured assembly, an approved revision and a proposed change for the day the unit will be built.',
    terms:
      'as of date effective through starts later expired due still needs approval captured proposed pending revision register',
    steps: [
      [
        'Choose the assembly',
        'In **Find BOMs**, check the part number and source revision. Choose **Build date** on that row. On a narrow screen, use the calendar button.',
      ],
      [
        'Check the planned day',
        'Enter the **Build date** and choose **Check date**. Read the result at the top first. It identifies the structure the check can resolve for that day.',
      ],
      [
        'Read the placements in that version',
        'Expand **direct placements in date**. Match the position, item and reference. Both date boundaries count. A line effective through December 25 is still included on December 25. Keep the sign and stock unit when reading usage.',
      ],
      [
        'Compare the proposal separately',
        'Expand the placements under **Submitted for approval**. HINGE-B was proposed for December 24. On December 25 the captured line still shows HINGE because the change needs approval. Change the day and choose **Check date** again to compare another build.',
      ],
    ],
    outcome:
      'You can identify the dated structure and explain which changes still need review. The check leaves production and Planning unchanged.',
    warning:
      'Ask Engineering to resolve missing or conflicting dates, a changed capture or a serial restriction before relying on the result. The check cannot recover a missing historical capture.',
    related: ['find-bom', 'revision-history', 'bomcopy-task-overlap'],
  },
  {
    id: 'bomcopy-task-shared-positions',
    page: 'bom-editor',
    title: 'Check shared positions before replacing decals',
    summary:
      'Make a reusable design, change three labels on the second panel and verify that the first panel keeps its original labels.',
    terms:
      'shared parts placements separate repeated subassembly exact occurrence trace path reusable design variant grouped decal substitutions second panel original label marked branches unique serial',
    steps: [
      [
        'Choose the scope first',
        'For another design, choose **Duplicate** on the captured BOM in **Find BOMs**. Enter an unused root number and description. For a change to one serial, start in **Copy assembly**, check the eligible serial, model and revision, then choose **Only** for that serial.',
      ],
      [
        'Count positions before separating a panel',
        'Expand the shared parts in **Duplicate BOM**. Here SUB appears twice. Choose **Separate** at position 2 and **Continue in Copy assembly**. Position 1 should still use the existing panel. Check **Reusable design · No serial link** for this example.',
      ],
      [
        'Select each label by its path',
        'In **Marked branches**, 2.1 means the first line inside the second panel. Match the reference and stock unit, enter the Spanish decal number in **Replacement part** and press **Enter**. Repeat for 2.2 and 2.3. Choose each replacement explicitly, even when two positions use the same number.',
      ],
      [
        'Number the changed branch',
        'Choose **Number assemblies**. Check the root carried over from Duplicate. Enter a new number and description for SUB at 2. If a new number is requested for SUB at 1, return to Components and check which line you edited.',
      ],
      [
        'Check other parents and serials',
        'Choose **Review copy**. Check the new root and branch numbers, then read **Other parents keeping** SUB. The other serial in this example keeps the original panel. For a single-serial change, also verify the exact serial at the top of the review.',
      ],
      [
        'Compare changed and unchanged paths',
        'Under **Selected substitutions**, check all three original and new paths. Expand the placements that still use the original part. They should all start with 1 here. Correct any unexpected paths before saving the draft for one ECN.',
      ],
    ],
    outcome:
      'The root and second panel have new numbers. The original panel and its other parents keep their BOMs. Shared counts include existing replacement parts and their children.',
    warning:
      'If the count is partial, check the unconfirmed components before relying on it. Approval of a single-serial copy links it in Companion only. Confirm the pc/MRP and Planning assignment with Engineering.',
    tip: 'A marked branch needs an edit inside it. Choose **Keep unedited branches shared** if you no longer need a separate copy. In **Copy from BOM**, **Leave out** excludes a child from the selected lines.',
    related: ['duplicate-bom', 'copy-assembly', 'where-used'],
  },
  {
    id: 'bomcopy-task-overlap',
    page: 'bom-editor',
    title: 'Check overlapping usage on the same reference',
    summary:
      'Inspect the two lines that use one mount on the same day, then correct the dates or explain a planned overlap.',
    terms:
      'one day overlap effective from effective through matching reference duplicate line warning date range offset save description',
    steps: [
      [
        'Open the intended line',
        'Select its reference cell. In **BOM line details**, check **Effective from** and **Effective through**. A replacement starting on the last day of the old line shares that day with it.',
      ],
      [
        'Inspect both uses',
        'Expand **overlapping use**. Compare the reference, interval, part numbers, signed quantities and stock units. Choose each line in the pair to check its dates. A different mount on the same parent is a separate use.',
      ],
      [
        'Decide whether both belong',
        'For a clean handoff, start the new use the day after the old one ends and check that the warning clears. If both are needed for a planned trial, keep both lines and choose **Explain in Save description**.',
      ],
      [
        'Leave a reason with the revision',
        'Name the mount and the reason for using both parts. Choose **Save Preliminary**. Check for the save confirmation before leaving the editor.',
      ],
    ],
    outcome:
      'The saved revision records the intended dates and any explanation. Engineering can review the overlap without losing a repeated position or signed offset.',
    tip: 'The check compares matching nonblank references on one parent. Check unlabeled positions separately.',
    related: ['edit-bom', 'bomcopy-task-build-date', 'revision-history'],
  },
  {
    id: 'bomcopy-task-blockers',
    page: 'bom-editor',
    title: 'Trace the component blocking a BOM submission',
    summary:
      'Follow two paths to the same request, find the next review and recognize a component awaiting capture.',
    terms:
      'why blocked submit component approvals trace blockers paths dependencies waiting on components verified awaiting capture pending request',
    steps: [
      [
        'Start from the saved parent',
        'Open the Preliminary and save any changes. Under **Component approvals**, choose **Trace blockers**. The trace uses the component requests linked to this saved revision.',
      ],
      [
        'Find the next review',
        'Read **Ready for review** at the top. In the example, the submitted HINGE request appears once. Its positions 1.1 and 2.1 lead through two placements of FRAME. Both depend on that one request.',
      ],
      [
        'Follow the dependency',
        'Check which parent is **Waiting on components**. When an **Open** action is available, use it to inspect that request. Each component needs its own ECN. An incomplete trace needs a check of the affected branches first.',
      ],
      [
        'Refresh after the request changes',
        'Choose **Check again**. **Verified · awaiting capture** means the refreshed source still needs to include that component. Wait for a fresh capture and check again before resuming the parent.',
      ],
    ],
    outcome:
      'You know which request needs attention and every listed position it affects. Submitting the parent checks its dependencies again.',
    related: ['inline-component', 'review-bom', 'approve-ecn'],
  },
] as const satisfies readonly Guide[];

export const bomcopyTasksCaptions = {
  'bomcopy-task-build-date': [
    'Find the parent assembly in the BOM register. Here we need FAB-001.',
    'Use Build date on that row to compare revisions without opening a draft.',
    'Enter the day the unit will be built. This example uses December 25.',
    'Check date compares the capture and available changes for that day.',
    'Read the result first. The check identifies the captured pc/MRP structure.',
    'Expand the captured placements to see which direct lines are in date.',
    'The end day counts. HINGE is included through December 25.',
    'Open the submitted version separately to compare the proposed change.',
    'The proposal lists HINGE-B for the same mount. The captured line still uses HINGE.',
    'The proposed date has passed. Approval is still required.',
  ],
  'bomcopy-task-shared-positions': [
    'Start a reusable variant with Duplicate on the captured assembly.',
    'Enter a new root number. The original assembly keeps its own number.',
    'Describe which panel will change so the reviewer knows the intended scope.',
    'One shared part has two placements. Expand the list before making a copy.',
    'Separate the second use of SUB. The first panel should stay shared.',
    'Continue in Copy assembly carries the marked position and new root into the editor.',
    'The copy has no link to a serial number. For one eligible unit, choose Only with its number.',
    'At 2.1, enter the selected Spanish label number and press Enter.',
    'Choose 2.2 explicitly. Matching part numbers can be used in different places.',
    'Use the same label for this second position and confirm it with Enter.',
    'Check the third position on the second panel. Its reference calls for the large label.',
    'Choose the large label separately. Confirm its description and unit.',
    'The root and one panel need new BOMs. Four existing part numbers occupy seven positions.',
    'Number assemblies lists just the root and branches that need separate BOMs.',
    'Check the root, then give SUB at position 2 its own unused number.',
    'Describe the panel change. There should be no new number for position 1.',
    'Review the proposed copy before saving it.',
    'Another serial also uses SUB. Check that it keeps the original panel.',
    'Check all three substitutions together. Only the second panel should have new paths.',
    'Expand the positions that still use the original English label.',
    'All three unchanged positions begin with 1. The first panel keeps its original BOM.',
  ],
  'bomcopy-task-overlap': [
    'Select Top mount on line 2. Check the reference as well as the repeated part number.',
    'Move the start to December 25 for a planned one-day trial.',
    'Expand the overlapping use warning to compare the affected lines.',
    'Both parts use Top mount on December 25. Check their quantities and stock units.',
    'Open line 1 from the warning to inspect the other end of the overlap.',
    'The first use ends on December 25. For a clean changeover, the second would start the next day.',
    'This trial needs both parts, so choose Explain in Save description.',
    'Describe why the two mounting patterns are used together.',
    'Save Preliminary keeps both lines and the explanation for review.',
    'Check for the save confirmation before leaving the editor.',
  ],
  'bomcopy-task-blockers': [
    'Find the parent whose Preliminary is waiting on components.',
    'Open the saved revision. Save any edits before tracing linked requests.',
    'In Component approvals, Trace blockers follows the saved links through the assembly.',
    'HINGE is the next submitted request ready for review.',
    'Position 1.1 reaches HINGE through the first FRAME.',
    'Position 2.1 reaches the same request through the second FRAME.',
    'FRAME is waiting on components. Review the hinge request first.',
    'After the request changes, use Check again to refresh both paths.',
    'The hinge is verified and awaiting capture. Wait for refreshed data before continuing.',
  ],
} as const satisfies Record<(typeof bomcopyTasks)[number]['id'], readonly string[]>;
