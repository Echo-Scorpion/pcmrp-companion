import { captionsFor, type Tutorial } from './tutorial';

export const operationsTutorials = [
  {
    id: 'learn-help',
    page: 'basics',
    revision: {
      number: 2,
      step: 'Follow a worked example',
      note: 'Use the Handbook for a full example and the Glossary to check an unfamiliar word.',
    },
    title: 'Find an answer and return to your task',
    summary: 'Find a worked example, look up a word or open a short answer over your current task.',
    terms:
      'documentation tutorials lesson training learning video how to help F1 keyboard completion completed changed steps review updates progress return recover guide manual handbook glossary chapters courses resume dark light reading mode',
    steps: [
      [
        'Start close to your work',
        'Choose **Help** beside a page title to search that page. Press **F1** or choose **All pages** for all available guides. The installed app includes the lessons and videos. Core Help works offline. Optional systems need confirmed access.',
      ],
      [
        'Follow a worked example',
        'From **Home**, choose a job. Or open **Handbook**, choose a role and search for “narrow a long list”. Open the Inventory example. Expand **Words in this example** to check a term. Use **Jump to a written step** to skip ahead. **Glossary** links words to examples too.',
      ],
      [
        'Ask in your own words',
        'Press **Ctrl+K** in the library to search. Enter a task, control name or phrase from a caption. Press **Enter** to open the first match. Use **Overviews** for a quick introduction or **Videos** for full-window examples. Choose **Read video steps** even when a clip is unavailable.',
      ],
      [
        'Choose where to begin',
        'If **Courses** appears, choose a longer example. Select a chapter or use **Jump to a step**. Pause to try the exercise and open **Check your answer**. **Resume at** takes you back to your saved step. Use the sun or moon button to change the reading colors.',
      ],
      [
        'Follow an interruption',
        'Choose **Recovery** or a help link beside a warning to open a particular step. Read it, then choose **Return to task** or press **Esc**. Help never retries a request.',
      ],
      [
        'Pick up where you left off',
        'Choose **Mark complete** for your own reference. **Completed** lists finished lessons. Clear the search and choose **All pages** to see all your marks. For a revised lesson, choose **Review updates**, **Show changed step**, then **Mark reviewed**.',
      ],
    ],
    outcome:
      'Saved marks belong to your sign-in on this computer and in this workspace. If storage is unavailable, marks last only until you close Help.',
    related: ['welcome', 'navigation', 'updates'],
    captions: [
      'Help beside a page title starts with guides for that page. F1 opens the full library.',
      'Choose Handbook to see a complete job, including the result and a common mistake.',
      'Type what you need to do. Here we need to narrow a long list of parts.',
      'Open the example about finding the right part.',
      'Start with the sample request. We know two words from the description, boom and bracket.',
      'Look up unfamiliar words without leaving the example.',
      'This search requires both words. Check the number on the matching part.',
      'Mark complete keeps a personal reminder for this sign-in.',
      'Return to the list. Your original page is still open underneath.',
      'Completed shows finished lessons that match this search. Clear the filters to see the rest.',
    ],
  },
  {
    id: 'checklist-match',
    page: 'books',
    title: 'Find a serial in a retained checklist PDF',
    summary:
      'Confirm the serial on the page when a Book includes several units or repeated references.',
    terms:
      'checklist serial PDF wrong page text match unindexed missing page repeated serial number audit sheet sections',
    steps: [
      [
        'Open the retained checklist',
        'Select the original generated Book. Under **Production checklists**, choose **Preview** for the intended unit. A print group can include its audit page. A combined PDF can include several serials.',
      ],
      [
        'Verify the page itself',
        'Compare **Checklist serial**, the printed serial, headings and page number. **Text match** identifies a candidate. A reference on another page can also contain that serial.',
      ],
      [
        'Check another unit',
        'Choose another serial in the list. After moving manually with **Page number**, use **Find checklist** to return to the matching text. Inspect the surrounding pages and any audit sheet.',
      ],
      [
        'Handle a missing match',
        'If text cannot be found, browse the original pages manually. If the page is missing or belongs to the wrong model, pause distribution and check the selected units and template with the person preparing the Book.',
      ],
    ],
    outcome:
      'You have checked the intended unit against the retained output before handing it to production.',
    related: ['book-start', 'book-print'],
    captions: [
      'Start with the serial in Production checklists on an already generated Book.',
      'A text match points to a candidate page. Verify the serial on that sheet.',
      'Compare a second serial in the same retained Book.',
      'Enter a page number to inspect an adjacent sheet.',
      'Find checklist returns to the matching serial after a manual page change.',
    ],
  },
  {
    id: 'packet-components',
    page: 'work-orders',
    title: 'Add a component as another Work Order',
    summary: 'Check how a parent quantity becomes a separate component packet.',
    terms:
      'subassembly add component own work order child manual required usage quantity multiply packet combined PDF',
    steps: [
      [
        'Choose the parent quantity',
        'In **Work Orders**, search for the assembly. Enter **Manual quantity** and choose **Add**. In the example three parent assemblies each need ten of the same component.',
      ],
      [
        'Inspect direct requirements',
        'Expand **Components** for that parent. Confirm the indicated manual quantity in the table and compare the component requirement with what is already available.',
      ],
      [
        'Add only the work required',
        'Choose **Add component** for an assembly that needs its own packet. Verify the proposed quantity and edit it if the job calls for a different amount. Check for duplicate selections.',
      ],
      [
        'Review the packet list',
        'Check both quantities under **Review captured Work Orders**. Generate retained PDFs only when the selection is correct. Check the combined view or individual files before printing.',
      ],
    ],
    outcome:
      'The parent and child have separate packet quantities. For the example, the parent quantity is 3 and the component requirement is 30.',
    related: ['work-order', 'packet-print'],
    captions: [
      'Three parent assemblies have been selected for this job. Open their direct components.',
      'Check the required quantity for this build. Three parents need thirty of this component.',
      'Add the component only if it needs a separate Work Order.',
      'Check both assembly quantities before generating the packet group.',
      'Generate the retained PDFs for these reviewed quantities.',
      'Use the combined view to check the whole set or select an individual PDF.',
    ],
  },
  {
    id: 'packet-print',
    page: 'work-orders',
    title: 'Check a Work Order packet group before printing',
    summary: 'Keep build quantities, paper copies and printer capability separate.',
    terms:
      'packet print retained PDFs copies per packet number of sets staple printer queue direct PDF unconfirmed printing',
    steps: [
      [
        'Check the retained set',
        'Open the generated Work Order PDFs on the original device. Compare the assembly, manual quantity and packet order with the requested job.',
      ],
      [
        'Review earlier submissions',
        'Choose **Print packet group**. Review group history before sending anything. For a missing reply, inspect the Windows queue and physical output before starting another group.',
      ],
      [
        'Choose the printer and copies',
        'Use **Load Windows printers** and select the approved printer. **Copies per packet** sets the number of printed sets. Choose stapling only where it is supported.',
      ],
      [
        'Confirm the queue',
        'Confirm direct PDF support only when you know this queue accepts it. Check the packet count and copies before sending. A Windows submission still needs a physical output check.',
      ],
    ],
    outcome:
      'You know the exact packet group and number of sets before submitting anything to a printer.',
    related: ['work-order', 'printer', 'packet-components'],
    captions: [
      'Print packet group opens a review of the already generated files.',
      'Read the retained group history before starting another print.',
      'Load Windows printers to review available queues. This example uses a simulated list.',
      'Choose the intended queue. Verify its PDF and stapling capabilities.',
      'Two copies means two paper sets. The build quantity is unchanged.',
      'Only confirm a compatible queue. This example stops before any print submission.',
    ],
  },
  {
    id: 'suggestion-review',
    page: 'settings',
    title: 'Review suggestions as an administrator',
    summary: 'Read feedback by page and collect only the entries needed for follow-up.',
    terms:
      'suggestions inbox feedback administrator copy individual suggestion older newer previous page',
    steps: [
      [
        'Open the shared inbox',
        'With administrator access, open **Settings → Suggestions**. Employees can submit a suggestion without access to the inbox.',
      ],
      [
        'Locate the entry',
        'Use the suggestion number, time and page to identify the task. **Older** and **Newer** move between sets of entries. Return to the newest entries to see recent feedback.',
      ],
      [
        'Update the sender',
        'Choose **Review** and set **Review status**. Updated services offer **In progress**, **Complete** and **Not doing**. Choose **Save review**. The person who suggested it can check **My suggestions** for the status and any reply.',
      ],
      [
        'Limit what you copy',
        'Use the individual copy button for a single entry or **Copy page** only when all entries are needed. If clipboard access is unavailable, review the displayed copy text. Keep employee details in the authorized workspace.',
      ],
    ],
    outcome:
      'You can identify the right suggestion for follow-up without sending a second copy of the feedback.',
    related: ['suggest', 'permissions'],
    captions: [
      'Administrators can review suggestions from Settings.',
      'Open the inbox to see entries from different pages.',
      'Use the suggestion number and page to find the task being discussed.',
      'Copy just the individual entry when that is all you need.',
      'Older moves to an earlier set of entries.',
      'Newer returns to the more recent suggestions.',
    ],
  },
] as const satisfies readonly Tutorial[];

export const operationsCaptions = captionsFor(operationsTutorials);
