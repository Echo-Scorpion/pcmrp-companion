import type { Guide } from './guide';

// Link related workflows directly so employees can start from either a symptom or a task.
export const recoveryTasks = [
  {
    id: 'recovery-task-receipt',
    page: 'purchase-orders',
    title: 'Find a missing receipt reply after reopening Companion',
    summary:
      'Match a saved receiving request to a receiver and order revision without moving stock twice.',
    terms:
      'review my work pending work lost reply receipt missing confirmation receipt timeout check receipt after restart inspection receiving posted twice device reminder posting unconfirmed shared companion practice check destination acknowledge rejection',
    steps: [
      [
        'Leave the original alone',
        'If Receiving still shows the interrupted form, use **Check order** there. Keep the slip. In this example three pieces on slip S-095 were sent to inspection. Do not enter them again.',
      ],
      [
        'Return on the original device',
        'If the window already closed, sign back into the same workspace with your own account. Choose **Review my work** and **Pending work**. Match the order under **This device**. The reminder omits slip details.',
      ],
      [
        'Read the original command',
        'Choose **Check receipt**. A matching receiver and revision identify the recorded request. If the service confirms the request was rejected, review that revision and any later entries before choosing **Acknowledge rejection**. If the result is missing or uncertain, keep the reminder and ask Receiving to check the order.',
      ],
      [
        'Compare the movement',
        'Choose **View revision**. Match the part, slip, quantity and destination. In this example receiver 000120 put three pieces on Hold. Once checked, return to the reminder and choose **Remove verified reminder**. That clears only this computer’s reminder.',
      ],
    ],
    outcome:
      'You can hand Receiving a specific receiver and revision or flag an unresolved request. Neither check resubmits the receipt.',
    warning:
      'A missing reminder does not prove failure. Check the original order before another entry. Practice and shared orders are separate. Use **Posting readiness** to confirm the destination for any new transaction.',
    related: ['po-delivery', 'po-inspect', 'recovery-task-handoff'],
  },
  {
    id: 'recovery-task-binder',
    page: 'work-orders',
    title: 'Record missing binder pages after a printer jam',
    summary:
      'Document which packet was short, who checked it and why another copy may be needed. Keep the Windows receipt intact.',
    terms:
      'paper jam lost pages reprint reason physical binder checks paused print group submission uncertain unaccounted for packet missing sheet duplicate print work order report book another shift',
    steps: [
      [
        'Find the affected submission',
        'Start in the original print panel. Returning later? On that computer, choose **Review my work** and **Pending work**. Under **This device**, match the device and group or submission reference before choosing **Open**. If prompted, select the saved job. The same PDF can have several print records.',
      ],
      [
        'Check the paper',
        'Compare the retained packet and page count with the binder. In this example the first packet has two pages. Page 1 came out before the jam. The next packet was never attempted. Keep those two situations separate.',
      ],
      [
        'Record what you saw',
        'Expand **Physical binder checks** for this group and choose **Refresh checks**. Select the packet, enter your initials and choose **Some pages missing**. Enter **2** for the missing page. Use **Whole packet missing** if none arrived or **Unaccounted for** if unsure.',
      ],
      [
        'Leave a clear handoff',
        'Choose **Paper jam** for the reprint request, then **Record binder check**. Read the saved entry back. Give the next shift the group reference, packet and missing pages. These checks stay with your own account.',
      ],
    ],
    outcome:
      'The entry preserves the finding and reprint reason alongside the original submission. No packet was resent.',
    warning:
      'Continue handles only packets never attempted. A linked reprint can duplicate the entire group. Check the queue and binder first. If saving was interrupted, refresh the checks before recording another entry.',
    tip: 'Book and Production Report print panels also offer physical checks. For several missing pages in one packet, enter ordered ranges such as **2-3,5**.',
    related: ['packet-print', 'book-print', 'report-history', 'recovery-task-receipt'],
  },
  {
    id: 'recovery-task-part-history',
    page: 'inventory',
    title: 'Trace a part change and check the catalog and drawings',
    summary:
      'Compare an engineering decision with a purchase revision, a stock capture and the evidence behind a quote or Book.',
    terms:
      'part history why did the recommendation change timeline part type assignment engineering reason ECN order revision audit quote readiness stale supplier catalog price capture check drawings book readiness different drawing set published',
    steps: [
      [
        'Search for the exact part',
        'Choose **Review my work**, then **Part history**. Enter the full part number, including leading zeroes, and choose **Find history**. The latest entries come first. A search shows up to 16 records per area.',
      ],
      [
        'Follow the dates and reasons',
        'Compare the Part Type assignment, ECN reason and order revision. Use **Open ECN** or **Open revision** when offered. A company publication shows when data became available. Look for a stock change on this particular part before drawing conclusions.',
      ],
      [
        'Check a price before asking for a quote',
        'Choose **Current inventory** and request a quote for the part. Choose **Check catalog** and expand **Quote readiness**. A successful stock check can sit beside yesterday’s stale supplier capture. Confirm the price and availability with the supplier.',
      ],
      [
        'Check the drawing set before a Book',
        'In **Book Builder**, select the order and choose **Check drawings** beside **Book readiness** when available. If a different set was published, review a new Book. Check each missing drawing even when the sets match.',
      ],
    ],
    outcome:
      'You can identify the record behind a decision, distinguish stock age from catalog and drawing age, and explain any evidence still missing.',
    warning:
      'Access and retained history limit the results. An absent record does not rule out a change. These checks read saved publications and do not update the source or clear Book warnings.',
    related: ['assign-type', 'part-purchasing', 'supplier-prices', 'book-start', 'drawings'],
  },
  {
    id: 'recovery-task-handoff',
    page: 'settings',
    title: 'Hand off an access problem and check recovery evidence',
    summary:
      'Report a startup reference, find windows holding up an update and distinguish a recent upload from a tested restore.',
    terms:
      'support handoff setup missing installer cannot start permission refused OP-ACCESS OP-CONNECT OP-SIGNIN OP-SETUP OP-VERSION OP-BUSY update downloaded blocking windows return to practice administrator recovery readiness backup restore exercise independent source',
    steps: [
      [
        'Record the startup reference',
        'Give support the time and the reference shown. For **OP-ACCESS**, ask an administrator to review your account in **Settings**. For **OP-CONNECT**, check the connection and refresh Inventory. For missing setup, ask for the approved installer and prepared connection.',
      ],
      [
        'Identify an update that is waiting',
        'When Companion opens, choose the version button. Record the running and downloaded versions separately. Under **Open in this Windows sign-in**, use **Return** to find another window. Save your work and close each window yourself, including Practice.',
      ],
      [
        'Check the administrator record',
        'If recovery is in question, an administrator can choose **Review my work**, then **Recovery readiness**. Compare the latest management upload with the last verified Companion restore. Read its date, scope and covered areas.',
      ],
      [
        'State what is still unknown',
        'Check **Independent source backup** and **Independent source restore** separately. Ask the backup owner for any missing proof. For example, report that the earlier isolated exercise covered the database and retained documents while the source restore is unknown.',
      ],
    ],
    outcome:
      'Support receives the relevant reference, version or verified coverage. This view cannot start an installation or restore.',
    warning:
      'Never send passwords or raw logs. The window list can be incomplete. If Return fails, check the Windows taskbar. Neither a working desktop nor a recent upload proves recovery.',
    related: ['connection', 'permissions', 'updates', 'recovery-task-receipt'],
  },
] as const satisfies readonly Guide[];

export const recoveryTasksCaptions = {
  'recovery-task-receipt': [
    'Shared Companion says Posting unconfirmed. Leave the original slip alone. The three pieces may already be on Hold.',
    'If the window has already closed, reopen the same workspace on this computer and choose Review my work.',
    'Under This device, match order 93. A reminder records a missing reply, even if the service has finished.',
    'Check receipt looks up the original request. It cannot create another receiver.',
    'Receiver 000120 matches. Note revision 18 before checking the paper slip.',
    'Open the exact revision. A later change to this order would not explain the missing reply.',
    'Slip S-095 accounts for three pieces on Hold. Keep those pieces out of usable stock.',
    'Close the historical view after checking the part and quantity.',
    'Return to your own pending work to clear the reminder.',
    'Read the same receipt again. If the result is missing, leave the reminder for follow-up.',
    'Remove the verified reminder only after the slip, receiver and destination agree.',
    'Only the local reminder is gone. The receipt and order history remain.',
  ],
  'recovery-task-binder': [
    'One packet stopped at the printer. Submission uncertain tells us to check the binder before sending anything else.',
    'The second packet was never attempted. Continue would skip the first packet, even if its last page is missing.',
    'Open Physical binder checks for the group you inspected.',
    'Refresh checks first. Read any earlier findings before adding your own.',
    'Match packet 1 to UTLN-TEST. The retained packet has two pages.',
    'Enter your own initials so the next person knows who checked the binder.',
    'Page 1 is in the binder. Choose Some pages missing.',
    'Enter 2 for the missing page within this packet. Keep the sheet you already have.',
    'Choose Paper jam to explain why a replacement is requested. This choice starts no print job.',
    'Record binder check saves the observation separately from the Windows result.',
    'Refresh and read the saved entry back before handing over the group.',
    'Give the next shift the group reference, packet and missing page. Check for duplicate sheets before any linked reprint.',
    'The original Windows result remains uncertain. Your physical check leaves it intact.',
  ],
  'recovery-task-part-history': [
    'A recommendation changed for FAB-001. Open Review my work to look for evidence.',
    'Part history brings the records you can read into one timeline.',
    'Enter the full part number. Keep any leading zeroes.',
    'Find history reads the latest entries for this part.',
    'Compare the earlier Part Type assignment with the reason Engineering recorded for this change.',
    'Open revision points to the exact order revision containing this part. You can inspect it without editing.',
    'The later capture shows the stock change. The sequence alone cannot tell you why it happened.',
    'Switch to Current inventory to check what is available now.',
    'Start a quote for the same part. Leave it unsent while you check the source.',
    'Check catalog reads the saved supplier records for this selection.',
    'Open Quote readiness. A successful stock check can sit beside a stale price list.',
    'The catalog for FAB-001 is stale. Confirm price and availability with the supplier.',
    'Use Book Builder to check another source separately, the drawings used for a production packet.',
    'Select sales order SO1 and wait for its reviewed units.',
    'Check drawings compares the reviewed set with the latest published set.',
    'The set changed and a drawing is missing. Review a new Book and check the affected part before distributing it.',
  ],
  'recovery-task-handoff': [
    'Report the time and OP-ACCESS. Ask an administrator to review access in Settings. Reinstalling will not grant permission.',
    'Once access is restored, open the version menu to tell support which version is running.',
    'An update has downloaded. Look for open windows in this Windows sign-in.',
    'Return can bring Practice forward. Save and close each window yourself. Check the taskbar for others.',
    'Close this panel. The update record says nothing about recovery of your data.',
    'For recovery questions, an administrator can open Review my work.',
    'Choose Recovery readiness to see the latest reviewed evidence for this service.',
    'Compare capture and upload times. This row covers one database backup.',
    'The older isolated exercise covered the database and retained documents. Check what it left out.',
    'The independent source restore is unknown. Ask the backup owner for its date and coverage.',
    'Open the interpretation notes before handing over the results.',
    'Report the verified scope and any gaps separately. A recent upload alone cannot prove a restore will work.',
  ],
} as const satisfies Record<(typeof recoveryTasks)[number]['id'], readonly string[]>;
