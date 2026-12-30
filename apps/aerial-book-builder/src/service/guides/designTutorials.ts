import { captionsFor, type Tutorial } from './tutorial';

export const designTutorials = [
  {
    id: 'copy-assembly',
    page: 'bom-editor',
    title: 'Copy an assembly and submit one ECN',
    summary:
      'Change one repeated label for a single serial and review all newly numbered assemblies together.',
    terms:
      'copy assembly one ECN grouped proposal serial only reusable design change label Spanish repeated occurrences path number assemblies submit one ECN',
    steps: [
      [
        'Choose the intended scope',
        'Choose **Copy assembly**, enter the **Source assembly or serial** and press **Enter**. Check the source revision. For a serial-specific change, choose **Only** and the correct serial. For a reusable variant, use design scope.',
      ],
      [
        'Identify one occurrence',
        'Use **Find a component**. Four identical labels can have four different paths. Choose **Edit position** for the intended one, enter the **Replacement part** and press **Enter**. Verify its description and the other placements.',
      ],
      [
        'Name the copied assemblies',
        'Choose **Number assemblies**. Supply a new root number and a new number and description for each copied parent on that path. The other placements can still use the original items.',
      ],
      [
        'Review the whole copy',
        'Choose **Review copy**. Check the changes, expand unchanged lines and compare instructions. Choose **Save draft**. You can reopen the saved copy by its new root.',
      ],
      [
        'Request review',
        'Enter the **Reason for this copy** and choose **Submit one ECN**. Check **Submitted for review**. The reviewer can check the full proposal in **ECNs**.',
      ],
    ],
    outcome:
      'A single ECN ties the new root to its copied parents. The example changes the label at position 2.1 only.',
    warning:
      'Approval in Companion does not release an assembly copy to pc/MRP. Check the intended design and serial separately before production.',
    related: ['copy-branch', 'duplicate-bom', 'approve-ecn'],
    captions: [
      'Copy assembly keeps the root and its changed parents together in one proposal.',
      'Enter the source serial. Press Enter and check the revision before choosing the scope.',
      'This change applies to one serial. Select that unit only.',
      'Find all occurrences of the label in the original assembly.',
      'Use the full position to distinguish the second panel from the first.',
      'Look up the replacement and check its description.',
      'Number the copied assemblies along the selected path.',
      'Give this variant its own root.',
      'Give the second panel its own number. The first can keep its original identity.',
      'Review the new assemblies and instructions together.',
      'Expand the unchanged lines to check what the copy will share.',
      'Save the copy as a draft before requesting review.',
      'Explain the change for the reviewer.',
      'Submit one ECN for the whole copy. Approval remains a separate decision.',
      'Check that the copy reached review. Approval in Companion does not release this copy to pc/MRP.',
    ],
  },
  {
    id: 'bom-comments',
    page: 'bom-editor',
    title: 'Edit BOM comments without moving instruction lines',
    summary: 'Keep numbered pc/MRP instructions separate from your Companion revision note.',
    terms:
      'pc/MRP BOM comments blank lines numbered slots 20 lines routing instructions Companion revision note preserve spaces',
    steps: [
      [
        'Open the intended list',
        'In **BOM Editor**, open the intended assembly and check its revision. Choose **BOM comments**. Read the existing lines before editing.',
      ],
      [
        'Keep the line positions',
        'The **pc/MRP BOM comments** field has space for twenty lines. Keep intentional blanks where they belong. To insert text into an empty line, type on that line. Adding a new line moves the instructions below it.',
      ],
      [
        'Explain the revision separately',
        'Put the reason for the edit in **Companion revision note**. If Save is unavailable, check the message, line count and existing instructions. Resolve any conflict with the source before continuing.',
      ],
      [
        'Save a preliminary revision',
        'Choose **Save Preliminary**. Verify the saved result and review the change before sending it through the normal ECN process.',
      ],
    ],
    outcome:
      'The example fills line 2 and leaves the alignment instruction on line 7. The revision note stays separate.',
    related: ['edit-bom', 'review-bom', 'revision-history'],
    captions: [
      'Open BOM comments for the assembly you are editing.',
      'Check the existing lines and intentional blanks. The alignment instruction belongs on line seven.',
      'Fill the empty second line without moving the later instructions.',
      'Keep your explanation for the reviewer in the Companion revision note.',
      'Save a preliminary revision. A separate review is required for release.',
    ],
  },
  {
    id: 'external-part',
    page: 'bom-editor',
    title: 'Request a missing part number and resume the BOM',
    summary: 'Keep a request for an Inventory number separate from an approved engineering part.',
    terms:
      'part identity requests manage part numbers missing component request inventory number resume requested component new number check Inventory and resume',
    steps: [
      [
        'Check whether the part exists',
        'Search Inventory for the intended part and description. If your team needs to request a number, open the parent in **BOM Editor** and choose **Manage part numbers**.',
      ],
      [
        'Describe the request',
        'In **Part identity requests**, enter the **Part number**, **Description** and **Reason**. Choose **Submit part request** once. The request alone does not create an available component.',
      ],
      [
        'Return when Inventory is ready',
        'Choose **Check Inventory and resume** on the same parent. If the number is unavailable, wait for the Inventory update and verify the request before trying again.',
      ],
      [
        'Review the resumed line',
        'Check the returned part, required usage and line position before choosing **Save Preliminary**. Use **Parts** for a separate part design or engineering change.',
      ],
    ],
    outcome:
      'The BOM can use the requested number once Inventory confirms the part. You still control the preliminary save.',
    related: ['parts', 'inline-component', 'edit-bom'],
    captions: [
      'Use Manage part numbers for a component that needs to become available in Inventory.',
      "Check the requested identity and spelling against your team's numbering rules.",
      'Describe the component so the request can be checked.',
      'Explain where the component is needed.',
      'Submit the request once. Wait for Inventory to show the part before using it.',
      'In this example Inventory now has the part. Resume on the original assembly.',
      'Check the proposed component and usage before saving the preliminary BOM.',
    ],
  },
  {
    id: 'material-impact',
    page: 'bom-editor',
    title: 'Explain a change in material shortages',
    summary: 'Compare stock and requirements before and after a proposed BOM change.',
    terms:
      'material impact material requirements comparison quantity breakdown increased reduced shortage net shortage eligible stock recommendation decreased shortage',
    steps: [
      [
        'Open the comparison',
        'With the intended BOM open, choose **Material impact**. Check the affected parts and read the before and after quantities in the same unit.',
      ],
      [
        'Check both directions',
        'Use **Shortage decreased** to see where demand falls. Return to **All changes** to see new or increased shortages as well. Filter by part number or description.',
      ],
      [
        'Open the quantity breakdown',
        'Choose **Quantity breakdown** for one part. Compare eligible stock and the net shortage. In this example the stock stays at 3 EA and the shortage rises from 2 to 4 EA.',
      ],
      [
        'Check the proposed action',
        'Read the recommendation with the affected quantity and unit. Check current supply and demand with the planner before changing a job or order.',
      ],
    ],
    outcome:
      'You can explain why the example suggests making 4 EA. The comparison creates no job or purchase order.',
    related: ['where-used', 'bom-report', 'net-demand'],
    captions: [
      'Open Material impact to compare requirements for this proposed change.',
      'Check where the shortage falls. This fastener needs fewer units.',
      'Return to All changes to include increased shortages.',
      'Find the changed stripe by description.',
      'Open the breakdown to see how each quantity contributes.',
      'Eligible stock holds steady at three.',
      'The net shortage increases from two to four.',
      'Review the proposed action with the planner before changing supply.',
    ],
  },
  {
    id: 'vault-versions',
    page: 'vault',
    title: 'Compare the current Vault BOM with an earlier version',
    summary: 'Follow an Item back to its parent, then check what that parent contained when saved.',
    terms:
      'versions earlier revision version history current as saved BOM relationships Vault where used position included direct links revision comparison',
    steps: [
      [
        'Start with the component',
        'In **Vault**, connect to your approved session. Search **Items** for the component. Choose **Where used**, check the parent and open it.',
      ],
      [
        'Check the current placement',
        'In **Uses (BOM)** choose **Current** when available. Compare the part number, position, quantity and inclusion. A direct link alone cannot prove a complete parts list.',
      ],
      [
        'Compare the saved relationships',
        'Choose **As saved** for the same revision. The component list can differ from the current one. Check the view label and any partial-results message before drawing a conclusion.',
      ],
      [
        'Check an earlier version',
        'In **Versions**, open the intended earlier revision and return to **Uses (BOM)**. An **Earlier version** shows its saved relationships. Return to the current item to inspect current placements.',
      ],
    ],
    outcome:
      'You can explain which version and view showed a component. This lookup changes neither Vault nor the engineering BOM.',
    related: ['vault-details', 'vault-files', 'where-used'],
    captions: [
      'Search Vault Items for the component whose revision you want to check.',
      'Where used identifies the parent. Check its quantity and revision.',
      'Open the parent to compare its relationships.',
      "Uses shows the selected parent's BOM.",
      'In Current, confirm the component and position. This example shows direct links only.',
      'As saved shows the relationships stored with this revision.',
      'Versions lets you check an earlier revision separately.',
      'Earlier versions show saved relationships. Check this label before comparing.',
    ],
  },
] as const satisfies readonly Tutorial[];

export const designCaptions = captionsFor(designTutorials);
