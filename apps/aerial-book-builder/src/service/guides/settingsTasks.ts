import type { Guide } from './guide';

export const settingsTasks = [
  // ST7, ST2, ST4
  {
    id: 'settings-task-workstation',
    page: 'settings',
    title: 'Check your menu, printer and drafts on a shared computer',
    summary:
      'Bring your menu to a new computer, check whether its printer can staple a Book and return to unsaved work before sign-out.',
    terms:
      'my account new PC workstation switch users menu default top menus left side navigation save as my default printer lost stapling paper size finishing unsaved drafts pending requests sign out log off',
    steps: [
      [
        'Choose what follows you',
        'In **Settings → Navigation**, choose your layout. **Use Top Menus** takes effect here immediately. Choose **Save as my default** and check the saved layout under **On other computers**. It applies to your sign-in on this service when the computer has no local choice.',
      ],
      [
        'Check the printer at this desk',
        'Open **Printing**. Under **Books**, check the saved printer, paper and finishing. Use **Refresh printers** after a printer change. If the queue no longer supports stapling, choose a printer that can staple or select **No staple** if loose pages are acceptable. Leave the report settings alone.',
      ],
      [
        'Check what is still open',
        'Before switching accounts, open **My account**. Check the sign-in type and last verified role. **Unsaved here** lists tracked drafts. **Awaiting confirmation** means a request may already have reached the service. **Shared submissions** counts confirmed work.',
      ],
      [
        'Return to the draft',
        'Choose **Return** beside the printing draft. Check your choices, select **Save print preferences** and look for confirmation on this workstation. Check other windows separately. With a Companion employee account, open **My account → Sign out** and wait for **Sign in to Companion** before leaving.',
      ],
    ],
    outcome:
      'Your menu default can follow you. The printer choice stays on this workstation. Checking paper support leaves the PDF and tray unchanged and sends no test page.',
    tip: 'If this computer already has a different layout, choose **Use my default here** to switch. **Clear my default** leaves local choices in place. Practice and older services keep local menu choices.',
    warning:
      'The session summary covers participating forms in this window. Check an unconfirmed request before repeating it. Signing out can discard unsaved work.',
    related: ['navigation', 'printer', 'password'],
  },
  // ST1
  {
    id: 'settings-task-part-preview',
    page: 'settings',
    title: 'Test a part type before routing a shortage',
    summary:
      'Find out why a part qualifies for a Book work order but is missing from the manual picker. Compare what a production reader and a buyer can open.',
    terms:
      'part type preview sample rule test make or buy lead days BOM assembly manual work orders picker book builder production reports shortages destination supplier quotes buyer permissions purchasing MRP',
    steps: [
      [
        'Draft a rule',
        'With permission to manage part types, open **Settings → Part types** and choose **Add part type**. Give the example a name, choose **Make in-house** and check **Creates work orders**. Leave the shortage destination on **Automatic**.',
      ],
      [
        'Try a part with a BOM',
        'Expand **Try this rule on a sample part**. Enter an example number such as TEST-001 and select **Part with a BOM**. Read the lead time, Book eligibility, report and board visibility, then check **Resulting action**.',
      ],
      [
        'Compare an assembly',
        'The manual Work Orders picker lists assemblies only. Change **Sample structure** to **Assembly** and check the action again. This changes the sample only.',
      ],
      [
        'Try the same route with two jobs',
        'If available, set **Shortages action destination** to **Supplier Quotes**. Compare **Production reader** with **Buyer who can prepare quotes** under **Preview permissions**. Choose **Cancel** when you finish testing.',
      ],
    ],
    outcome:
      'You can see which action the sample would offer under each set of permissions before changing a shared rule.',
    warning:
      'The preview assumes one net shortage and the selected structure. It does not inspect an entire BOM, generate a packet or grant access.',
    related: ['part-types', 'route-shortage', 'work-order', 'settings-task-access'],
  },
  // ST3
  {
    id: 'settings-task-access',
    page: 'settings',
    title: 'Check what a receiver would lose before saving access',
    summary:
      'Compare current and proposed permissions, catch a lost receiving permission and restore it without granting purchase approval.',
    terms:
      'users employee effective access preview compare permissions current after save lost gained changed receiving receive inspect purchase orders lost access view prices purchasing visibility approval limit currency',
    steps: [
      [
        'Start with the right account',
        'With permission to manage users, open **Settings → Users**. Edit the receiver’s access and check the account name. Under **Effective access**, find **Receive and inspect purchase orders** and read the **Current** column.',
      ],
      [
        'Spot a dependency',
        'In this example, clearing **View supplier prices, quotes and purchase orders** also clears preparation, approval and receiving. Compare **Current** with **After save**. A **Lost** row means the employee would lose that action.',
      ],
      [
        'Keep receiving without approval',
        'Restore purchasing visibility, then select **Receive and inspect purchase orders** again. Verify that receiving is allowed and preparation and approval still say **No access**. Restoring visibility alone leaves the dependent permissions off.',
      ],
      [
        'Decide whether to save',
        'Scan the other rows for unexpected changes. For an approver, check the proposed amount and currency too. Choose **Cancel** to leave the account alone, or **Save access** only when the proposed actions match the approved duties.',
      ],
    ],
    outcome:
      'You can catch a change to someone’s duties before it takes effect. The service checks permissions again when you save.',
    related: ['permissions', 'purchase-permissions', 'settings-task-part-preview'],
  },
  // ST5, ST6
  {
    id: 'settings-task-suggestion-reply',
    page: 'settings',
    title: 'Include screen details in a suggestion and find the reply',
    summary:
      'Check what goes with your message, see how an administrator links matching reports and read your own status updates.',
    terms:
      'suggest an improvement feedback include screen details page version optional preview comparison my suggestions status history reply private administrator note inbox duplicate link follow suggestion number reviewing received resolved complete in progress not doing',
    steps: [
      [
        'Show where it happened',
        'From the affected page, open **Suggest an improvement**. Describe the problem and what would help. Review **Include screen details**, which starts checked. The preview can include the current and previous page, version, role and whether a draft or pending save is open here. Choose a task if helpful. In Supplier Quotes you can also select **This concerns the comparison**. Clear **Include screen details** to leave those details out. Administrators still see your signed-in account and submission time.',
      ],
      [
        'Send and check back',
        'Choose **Send suggestion** and look for **Suggestion sent**. To follow up, open **Suggest an improvement → My suggestions** with the same sign-in. Choose **Refresh** to check for updates. You can see your message, receipt and up to ten recent updates.',
      ],
      [
        'For administrators, check for a match',
        'In **Settings → Suggestions**, compare the reports. Open the newer report’s review. If it describes the same problem, choose **Follow another suggestion** under **Review status** and enter the original suggestion number without the #. For a separate issue, choose its own status. Updated services offer **In progress**, **Complete** and **Not doing**. Older **Resolved** entries keep their original label.',
      ],
      [
        'Keep the note and reply separate',
        'Use **Private administrator note** for internal follow-up and **Reply to this sender** for the answer the sender should see. Choose **Save review**. Check the status and the number after **Follows** on the linked report.',
      ],
    ],
    outcome:
      'Only the status follows the original report. Each sender sees replies addressed to that sender in **My suggestions**. The administrator note and the other report stay out of that history.',
    tip: 'If a response is lost, use **Retry sending** or **Retry review** on the pending request. Check for confirmation before starting a new message.',
    related: ['suggest', 'suggestion-review', 'settings-task-workstation'],
  },
] as const satisfies readonly Guide[];

export const settingsTasksCaptions = {
  'settings-task-workstation': [
    'On a shared computer, open Settings with your own sign-in.',
    'In Navigation, choose how you want to move between pages.',
    'Use Top Menus changes the layout on this computer right away.',
    'Save as my default applies your choice to new computers on this service.',
    'Check the saved layout. A computer where you already chose a layout keeps that choice.',
    'Now open Printing. Printer preferences belong to this workstation.',
    'Under Books, check the saved printer, paper and finishing before printing.',
    'This queue no longer supports stapling. Switch printers if you need staples.',
    'Loose pages are fine for this Book, so choose No staple.',
    'Before handing over the desk, open My account to check what is still open.',
    'The menu change is confirmed. The printer change is still a draft in this window.',
    'Use Return to go straight back to the unsaved printer choices.',
    'Save print preferences for this workstation.',
    'Look for confirmation. The report settings stay as they were.',
    'Check your other windows, then reopen My account.',
    'With the drafts cleared and no requests waiting, sign out of your Companion account.',
    'Wait for Sign in to Companion before handing the computer to the next employee.',
  ],
  'settings-task-part-preview': [
    'In Settings, use Part types to test a rule without changing the shared list.',
    'Start an example with Add part type.',
    'Name the draft so you can identify it in the preview.',
    'For this example, select Make in-house.',
    'Turn on Creates work orders. Keep the shortage destination on Automatic.',
    'Expand Try this rule on a sample part. The example assumes one net shortage.',
    'Enter a sample part number. You can use an example that is outside Inventory.',
    'Choose Part with a BOM as the sample structure.',
    'This made part qualifies for a Book work order.',
    'It also appears in production orders. Check the planning boards below.',
    'The manual Work Orders picker lists assemblies only. This part would be missing there.',
    'Switch the sample to Assembly. Now the action can open Work Orders for this sample.',
    'Try Supplier Quotes as the shortage destination to check who could use it.',
    'The production reader needs purchasing access to open Supplier Quotes.',
    'Choose Buyer who can prepare quotes under Preview permissions.',
    'Check the resulting action. This buyer could prepare a supplier quote.',
    'Choose Cancel to leave the shared rules unchanged.',
  ],
  'settings-task-access': [
    'Open Settings to check the effect of a proposed permission change.',
    'In Users, find the employee whose duties you are reviewing.',
    'Check the account name before opening the access editor.',
    'Read the Current column in Effective access. This receiver can inspect purchase orders.',
    'Try clearing purchasing visibility. Leave the change unsaved.',
    'Read the warning. Removing visibility also clears the permissions that depend on it.',
    'Lost means this employee could no longer receive and inspect orders after saving.',
    'Restore purchasing visibility first.',
    'Select receiving again. Restoring visibility alone leaves receiving off.',
    'The receiver can view supplier prices. Preparing quotes and orders still shows No access.',
    'Compare both columns. Receiving is back to Allowed.',
    'Check approval too. It should still say No access for this receiver.',
    'Cancel closes this example without changing the account.',
  ],
  'settings-task-suggestion-reply': [
    'Suppose the last heading gets cut off when you narrow this supplier comparison.',
    'Stay on Supplier Quotes and open Suggest an improvement.',
    'Describe what you see and what would help. Leave private details out of the message.',
    'Check the preview. Include screen details starts selected.',
    'Select “This concerns the comparison” to narrow down where the issue appears.',
    'Check the label and version. Clear Include screen details to send just your message.',
    'Send the suggestion and wait for confirmation.',
    'This example uses an administrator’s own suggestion. Administrators can review it in Settings.',
    'Open Suggestions and compare the new message with the earlier report.',
    'These describe the same issue. Open the newer report for review.',
    'Choose Follow another suggestion to share the original report’s status.',
    'Enter the earlier suggestion number without the #.',
    'Use the private administrator note for internal follow-up.',
    'Write the answer in Reply to this sender. Other senders will not receive this reply.',
    'Choose Save review to keep the reply and note.',
    'Check the status and the number of the report it follows.',
    'As the sender, reopen Suggest an improvement.',
    'Choose My suggestions to check messages sent from this sign-in.',
    'Here is the reply. The private note and the other sender’s report stay out of this history.',
  ],
} as const satisfies Record<(typeof settingsTasks)[number]['id'], readonly string[]>;
