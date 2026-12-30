export const documentsLessons = [
  {
    id: 'overview-documents',
    kind: 'overview',
    page: 'documents',
    title: 'Documents overview',
    summary:
      'Check which drawing, SOP or checklist applies when the library has a newer revision than the one on a job.',
    terms:
      'introduction tour walkthrough beginner basics getting started controlled documents old print superseded drawing preview original history withdraw withdrawn needs review review due grid folders tags filters compare revisions restore',
    steps: [
      [
        'Open Documents',
        'Library shows the latest revision of each document. Search for a number or part and check its title, revision and status. Only an approved revision can be pinned.',
      ],
      [
        'Read the original',
        'Choose Preview original. Compare the sheet with the work instructions. Download original saves a copy. Print all pages sends the selected revision to print preview.',
      ],
      [
        'Compare revisions',
        'Choose Revision history and select an earlier entry. Read the reason for approval and check which revision replaced it. Latest revision opens the newest record.',
      ],
      [
        'Check the job',
        'Open Pinned to work and search for the job or serial. A later approval leaves the original pin in place. Compare its revision with the one in the library.',
      ],
    ],
    outcome:
      'You can tell which revision the job received and whether a supervisor needs to review it.',
    warning:
      'Use Needs review to find older pins. Check a superseded revision with a supervisor. A supervisor can select that exact revision in Revision history and choose Withdraw. Never work from a withdrawn copy.',
    tip: 'Press / to search. Use Grid view to see the first page or pick a folder. Filters can include older revisions. Compare revisions shows the two originals on request. Drawings, SharePoint and Production Book have separate controls.',
    related: ['upload-document', 'use-documents', 'overview-forms'],
  },
  {
    id: 'upload-document',
    page: 'documents',
    title: 'Upload an engineering drawing and approve a document revision',
    summary:
      'Add an original PDF to Documents, verify the drawing in the preview and check its first approval in the library.',
    terms:
      'new document controlled documents upload uploading add original file PDF drawing image PNG JPEG scan SOP checklist engineering work instructions library supervisor administrator approve publish revision restricted source reference version SharePoint Vault',
    steps: [
      [
        'Check permission and find the document',
        'Open Engineering, then Documents. Search the library for the document number first. For an existing number, open its latest revision and choose New revision. For a first approval, choose New document.',
      ],
      [
        'Identify the original',
        'Keep the suggested number or enter your own. In this example use DW-26, revision A, and Four-hole mounting plate. Choose Drawing and Engineering. Administrators can add or rename choices in Settings → Document types.',
      ],
      [
        'Choose an authorized file',
        'Choose a file from this device or use From Documents to copy an approved revision. This example uses DW-26-A.pdf. You can also preview Excel values, text or a video. If a transfer stops, choose the same file and retry. Check the allowed formats and sizes beside Approved file.',
      ],
      [
        'Review the revision',
        'Use Browse to find a folder or create one for this approval. Add a reason if helpful. Choose Review revision to send a private copy for validation. Compare the preview with the authorized original. Here the plate has four holes. Check the number, revision and any work restrictions. Use Back to editing if anything differs.',
      ],
      [
        'Approve and check the library',
        'Only confirm the review if you have authority to retain and approve the file. Choose Approve revision. Check that DW-26 shows Rev A, the correct title and Approved. Use Pin revision separately to attach this copy to work.',
      ],
    ],
    outcome:
      'The library retains the approved original and records who approved it and when. Existing jobs keep their pinned revisions.',
    warning:
      'Only a Documents supervisor or administrator can approve while Documents is enabled. Leave restricted files out of Companion unless you have permission to store them here. Never paste a path, public link or credentials.',
    tip: 'For a SharePoint or Vault source, enter both the internal item ID in Source reference and the exact file version in Source version. The revision label is a separate value.',
    related: ['use-documents', 'overview-documents'],
  },
  {
    id: 'use-documents',
    page: 'documents',
    title: 'Pin an approved drawing to a job and serial',
    summary:
      'As a supervisor, attach an exact revision to one operation and verify the saved work references.',
    terms:
      'documents assign link pin drawing controlled file PDF SOP checklist operation job serial part number approve upload revision BOM occurrence SharePoint Vault source reference version',
    steps: [
      [
        'Find the approved drawing',
        'In Documents, enter the part in Search records and choose Search. In this example, FAB-001 needs DW-15, revision B. Check the approval and preview the original.',
      ],
      [
        'Identify the work',
        'Choose Pin revision. The part already set on this drawing stays fixed. Enter the job, serial and operation from the work paperwork. The example uses WO-16, serial 24 and 20 WELD.',
      ],
      [
        'Check the scope',
        'Review the references and add any work instructions. For an exact BOM occurrence, include the part, BOM revision and operation. This also requires BOM editing permission.',
      ],
      [
        'Confirm and verify',
        'Choose Confirm pin. In Pinned to work, check the saved job, serial and operation. For repeated parts, check the BOM revision, occurrence and pin instructions on each printed sheet.',
      ],
    ],
    outcome:
      'The work record opens its retained drawing. Pinning leaves the job and BOM unchanged.',
    tip: 'To recover a drawing, open Revision history and choose Restore as new revision on the earlier copy. Verify the retained file and source, give it a new label and explain why. Approving keeps the earlier pins intact.',
    related: ['upload-document', 'overview-documents', 'overview-forms'],
  },
  {
    id: 'overview-forms',
    kind: 'overview',
    page: 'forms',
    title: 'Dynamic Forms overview',
    summary:
      'See how a supervisor turns a reusable inspection template into a separate form for one job, serial and operation.',
    terms:
      'introduction tour walkthrough beginner basics getting started issue dynamic forms design template required inspection checklist measurements units signoff job operation serial',
    steps: [
      [
        'Open Dynamic Forms',
        'Issued forms lists work ready for an employee to fill in and earlier responses. Check the job, serial and operation before entering any results.',
      ],
      [
        'Review a template',
        'Open Templates. Select an approved revision and check its fields, limits and instructions. Print blank gives you a paper copy of the layout.',
      ],
      [
        'Issue one copy',
        'As a supervisor, choose Issue form. Enter the exact job, serial and operation, then check each reference. A part from the template stays fixed.',
      ],
      [
        'Check the assignment',
        'Choose Confirm issue. Find the new record in Issued forms. This issue keeps its own responses and the approved field layout even when the template changes.',
      ],
    ],
    outcome:
      'An employee can open a fresh form for the selected operation without changing another serial’s results.',
    tip: 'New to the designer? Choose Design form, then Start with an inspection. Set units and limits from the approved instructions. In Review revision, choose Try the form. The sample answers disappear when you close it.',
    warning:
      'If an older template is unsafe, open Revision history, select that revision and choose Withdraw. Its open drafts become read-only. A later revision stays unchanged.',
    related: ['design-form', 'use-forms', 'overview-documents'],
  },
  {
    id: 'design-form',
    page: 'forms',
    title: 'Design an inspection form with measurements and issue it to a job',
    summary:
      'Build a reusable Dynamic Forms template with required measurements, units and limits. Approve the layout and assign a blank inspection to one serial and operation.',
    terms:
      'dynamic forms create new build design designer template author inspection sheet quality check QC measurements measurement numeric fields add field units mm minimum maximum tolerance limits required mandatory approve issue assign job serial operation supervisor administrator',
    steps: [
      [
        'Start a reusable inspection',
        'Open Engineering, then Dynamic Forms. Choose Design form. Enter FI-26 as the form number, A as the revision label and Mounting plate inspection as the title. Leave work restrictions blank to reuse the layout across jobs.',
      ],
      [
        'Set the width limits',
        'In Field 1, enter Plate width for Field label and select Measurement for Field type. Enter mm in Unit, 49.90 in Minimum and 50.10 in Maximum. Keep Required checked so the operator must enter a width before signing.',
      ],
      [
        'Add the thickness check',
        'Choose Add field. Name Field 2 Plate thickness and select Measurement. Set the unit to mm and the limits to 2.90 and 3.10. Keep Required checked. Use distinct labels so the operator can tell the readings apart.',
      ],
      [
        'Approve the layout',
        'Enter the reason for approval and choose Review revision. Compare the units, limits and required fields with the inspection instructions. Use Back to editing to correct a mistake. When authorized, confirm the review and choose Approve revision.',
      ],
      [
        'Issue the approved revision',
        'On FI-26, Rev A, choose Issue form. Copy the exact job, serial and operation from the work record. The example uses WO-26, serial 31 and 1 · Finish. Include the operation number. Check the references and choose Confirm issue.',
      ],
      [
        'Check the blank responses',
        'In Issued forms, check the job, serial, operation and revision. Both readings should be empty, with each unit and limit shown. Leave the actual results for the employee performing the inspection.',
      ],
    ],
    outcome:
      'The operator has a blank inspection for this operation and serial. Each issue retains its own approved layout and responses.',
    warning:
      'Only a Dynamic Forms supervisor or administrator can approve and issue templates while the system is enabled. Use the limits from the approved inspection instructions for real work. The dimensions here are examples.',
    tip: 'Use Operator hint to explain where to measure. Drag fields or use the arrows to reorder them. Undo removal restores the last removed field. Find an existing open issue in Issued forms before trying again.',
    related: ['use-forms', 'overview-forms'],
  },
  {
    id: 'use-forms',
    page: 'forms',
    title: 'Save, sign and review an inspection form',
    summary:
      'Enter a measurement on an issued form, save a draft, then sign and check the retained responses.',
    terms:
      'dynamic forms operator inspection measurement millimetres decimal save draft complete sign signature print filled response historical evidence history exception notes correct correction one check at a time compare saved answers export Excel',
    steps: [
      [
        'Match the issue',
        'In Issued forms, find the job and confirm the serial, operation and revision. For this example, use WO-15, serial 23 and 20 WELD.',
      ],
      [
        'Enter the reading',
        'Record the actual value in the displayed unit. For a width of 3.250 mm, type 3.250. For a failed check or value outside the limits, add notes and tell a supervisor.',
      ],
      [
        'Save a draft',
        'Choose Save draft before leaving. Check the response version. Reopen this issue to continue. Drafts keep entered values and omit signoffs.',
      ],
      [
        'Complete and sign',
        'Check all required answers, including Inspection complete in this example. Confirm the responses under your own account and choose Complete and sign.',
      ],
      [
        'Review the evidence',
        'Check the value, signer and date. Use Print filled form for the signed copy. Earlier response shows the draft. Historical evidence identifies the latest response and any exception. Choose Return to latest evidence to see the current result.',
      ],
    ],
    outcome:
      'The issue retains a dated, signed response and the earlier draft. Signing records the findings without releasing the work.',
    warning:
      'For an error in a signed response, ask a supervisor to use Correct evidence, explain the change and sign the correction. The earlier response stays in history.',
    tip: 'Choose One check at a time for a guided inspection. Compare earlier response shows saved differences. A supervisor can use Export Excel under Recorded evidence to keep every saved version of the issue.',
    related: ['design-form', 'overview-forms', 'overview-documents'],
  },
] as const;

export const documentsCaptions = {
  'overview-documents': [
    'Open Documents to compare the latest approval with the revision a job received.',
    'The library shows the approved bracket drawing. Check the number and revision above the title.',
    'Choose Preview original to read the retained sheet.',
    'Revision B marks the notch on the left. Compare the sheet with the work instructions.',
    'Revision history shows earlier approvals for this drawing.',
    'Select revision A to see what changed.',
    'The notice says B supersedes A. Use the latest approval for new work.',
    'Pinned to work shows the actual revision attached to each job.',
    'WO-15 still has revision A. Check the change with a supervisor before using that copy.',
  ],
  'upload-document': [
    'Open Documents to add an original engineering drawing to the managed library.',
    'As a Documents supervisor, choose New document for a number that is not already in the library.',
    'Enter DW-26. Use the same document number for later revisions of this drawing.',
    'Enter A as the first revision label.',
    'Name the drawing Four-hole mounting plate. Check that Drawing and Engineering are selected.',
    'Choose the authorized PDF in Approved file. Only upload a file you have permission to keep here.',
    'An optional reason helps the next reviewer understand the change.',
    'Review revision uploads a private copy for validation before approval.',
    'Compare the preview with the approved source. Check that the plate has four holes.',
    'Confirm the review only if you can authorize retention and use of this revision.',
    'Choose Approve revision to record the decision under your account.',
    'Check Approved beside DW-26, Rev A. You can now pin this exact drawing to work.',
  ],
  'use-documents': [
    'As a supervisor, open Documents to pin an approved revision to an operation.',
    'Enter the part number from the job. This example uses FAB-001.',
    'Choose Search to narrow the library to that part.',
    'Check the drawing number and revision. This job needs DW-15, revision B.',
    'Choose Pin revision. The part from the drawing stays fixed.',
    'Enter WO-16 as the job number.',
    'Enter serial 24 to identify the unit.',
    'Enter 20 WELD and check all the work references.',
    'Choose Confirm pin to keep this exact revision with the work.',
    'Companion confirms the pin and opens Pinned to work.',
    'Check WO-16, serial 24 and the operation on the saved drawing.',
  ],
  'overview-forms': [
    'Open Dynamic Forms to see the inspections issued to individual jobs.',
    'WO-15 already has its own form. We need a separate copy for a different job.',
    'Choose Templates to find the approved layout.',
    'Check the width limits, units and required signoff before assigning the form.',
    'As a supervisor, choose Issue form.',
    'Enter the new job number, WO-16.',
    'Enter serial 24 so its readings stay separate from serial 23.',
    'Enter 20 WELD as the operation and review the assignment.',
    'Choose Confirm issue to create the work record.',
    'The issued form opens with the new job and its own blank responses.',
  ],
  'design-form': [
    'Open Dynamic Forms to create an inspection for a mounting plate.',
    'As a Dynamic Forms supervisor, choose Design form.',
    'Enter FI-26, revision A, and name the form Mounting plate inspection.',
    'Choose Measurement for Plate width. Set the unit to mm and the limits to 49.90 and 50.10. Keep Required checked.',
    'Choose Add field for a separate thickness reading.',
    'Set Plate thickness to Measurement. Enter mm, a minimum of 2.90 and a maximum of 3.10.',
    'Enter the reason for approval and choose Review revision.',
    'Check both required measurements against the inspection instructions. Confirm only if authorized.',
    'Choose Approve revision to make this layout available in Templates.',
    'Check FI-26, Rev A. Choose Issue form to assign a copy of this revision.',
    'Check job WO-26, serial 31 and operation 1 · Finish. Choose Confirm issue.',
    'The issued form opens for WO-26. Check that both measurements are blank and ready for the operator.',
  ],
  'use-forms': [
    'Open Dynamic Forms to enter the results of a bracket inspection.',
    'Check the job, serial and operation. This issue belongs to WO-15, serial 23.',
    'The field shows millimetres. Enter just the reading, 3.250.',
    'Save a draft if you need to pause. Signoffs wait until completion.',
    'Version 1 is saved. You can reopen this issue and continue.',
    'After checking the reading, mark Inspection complete.',
    'Confirm that these responses belong to this job, serial and operation.',
    'Choose Complete and sign to record the result under your own account.',
    'Check the retained reading of 3.250 mm and the signed response above it.',
    'Print filled form gives you a copy of this response.',
    'Choose Earlier response to compare it with the draft.',
    'The draft is still here. Return to latest evidence opens the signed version.',
  ],
} as const;
