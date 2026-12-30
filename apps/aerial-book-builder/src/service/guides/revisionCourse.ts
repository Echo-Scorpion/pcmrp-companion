import { prepareCourse } from './course';

export const revisionCourse = prepareCourse({
  id: 'course-revision-followup',
  page: 'procedures',
  title: 'Follow an approved change from the screen to the station',
  summary:
    'Find out who still uses an old clip check. Trace the link at Bay 8, check the people and lessons at Bay 4, and withdraw the right numbered set after a practice visit.',
  terms:
    'full tutorial worked example SOP supervisor work instruction procedure revision follow-up Check who is affected Who needs to know parent linked step reference missed unfinished checks training recheck qualification Skills courses tracked paper copy PDF placement withdrawal replacement INS-10',
  needs: ['skills', 'supervise:procedures', 'supervise:skills'],
  chapters: [
    {
      title: 'Find the approved clip check',
      detail:
        'Open **Procedures** and enter **INS-10** in **Find procedures**. If you get no matches, compare every character with the station label. In this example INS-01 has the last two digits reversed. Check the station, part, operation and approved revision before following any links.',
      cues: [
        'The new clip check is approved. Bay 4 still has old paper. Open Procedures in the practice account.',
        'The station label says INS-10. We typed INS-01. See what happens when two digits trade places.',
        'An empty list can mean a typing mistake. Read back the label before you create another instruction.',
        'Correct the number to INS-10, including the dash.',
        'Match the station first. The instruction we need belongs at Bay 4.',
        'Look for 3 and approved together. A later private draft would still need review.',
        'Open Verify clip spacing. We need to know exactly what changed before we brief the team.',
        'Read the number and revision aloud. This is INS-10, revision 3, approved.',
        'Confirm the part is CLIP-24 and the operation is Inspect. A similar title alone is easy to mistake.',
      ],
    },
    {
      title: 'Explain the change in one sentence',
      detail:
        'Read step 1, then choose **Next step**. Both versions give a gap of 12 to 14 mm. Revision 3 explains where to measure. Leave the reading blank during this review. Choose **Check who is affected** and check the revision at the top. This example needs a supervisor for both Procedures and Skills.',
      cues: [
        'Start with the label check. A clip with no marking needs to be set aside in this example.',
        'The bin label should read CLIP-24. Keep that check in the briefing even though it stayed the same.',
        'Go to the second step to see where to place the gauge.',
        'Explain the change at the station. Measure between the two inside faces of the clip.',
        'The example still calls for 12 to 14 millimetres. The words about the inside faces matter just as much.',
        'Leave the result blank. No one has measured a part during this review.',
        'Choose Check who is affected. It gathers earlier links, paper copies and unfinished work for this instruction.',
        'Match the heading to the revision you just read. Close and reopen the instruction if the revision changes.',
        'Revision 3 requires another check of earlier training. Approval left the old records in place.',
        'These lists show what your account can see. Ask a Skills supervisor for help if training is missing.',
      ],
    },
    {
      title: 'Read the earlier link inside the panel job',
      detail:
        'In **Instructions**, open **ASSEMBLY-2**. This is the parent instruction because its first step links to the clip check. Select **Read here**. The link keeps INS-10 revision 2 even though revision 3 is now current. Compare the wording and choose **Back to my steps**. Ask the owner to check affected jobs before revising the parent.',
      cues: [
        'Start with Instructions. One other guide refers to our clip check.',
        'Fit the panel uses the clip. We call it the parent because one of its steps links to INS-10.',
        'The panel job belongs at Bay 8 and has its own revision number, 5.',
        'Its link points to revision 2 of the clip check. Approval of revision 3 left that link alone.',
        'Open the panel instruction to see the step the Bay 8 crew will read.',
        'Check the header again. We have switched from the clip check to ASSEMBLY-2.',
        'Choose Read here in step 1. Keep the panel job open as you read.',
        'Use this line to find your place. The reference belongs to step 1 of the panel job.',
        'Here is the linked copy. Revision 2 was approved for this link.',
        'The warning tells us revision 3 is current. Check which revision the job requires before anyone continues.',
        '“Measure the clip gap.” The old wording leaves out which faces to use. That is the question for Bay 8.',
        'Return to the panel step. Reading the reference recorded no check on either job.',
        'If the owner needs a new link, use Create revision and the usual review. Leave this approved job intact today.',
      ],
    },
    {
      title: 'Separate a missed check from a started one',
      detail:
        'Use **Back**, reopen INS-10 and choose **Check who is affected**. In **Checks**, match each worker, date, job, operation and revision. Morgan has a missed check. Jo started another one. **Open check** takes you to that date. For now, stay in the review so you can check training and paper copies. Ask each worker what happened before changing a record.',
      cues: [
        'Go back to Procedures. We still need to check the people and paper linked to INS-10.',
        'Reopen the clip instruction, leaving Fit the panel unchanged.',
        'Make sure you are back on the approved third revision before reading the other lists.',
        'Open the follow-up lists again. Nothing has been withdrawn or signed.',
        'Choose Checks. There are two unfinished assignments based on earlier steps.',
        'Read across Morgan’s row. Job J-55, operation 2, was due on April 4 using revision 2.',
        'Missed means the due time passed. The record shows no start. Ask Morgan what happened on that shift.',
        'Open check goes to that date. Look there for the facts before deciding whether to reschedule.',
        'Jo has the same job number but operation 3 and a different date. Check both before acting.',
        'Unfinished means someone started this check. Find out where Jo stopped and preserve the work already done.',
        'Ask the supervisor to confirm the assigned revision. Never enter a reading from memory to clear a row.',
      ],
    },
    {
      title: 'Count skill targets and unfinished lessons',
      detail:
        'In **Skills**, count the jobs each person needs to demonstrate. Ari appears twice. Only **Set the jig** still needs a check. In **Courses**, look for the open lesson on the earlier instruction. **Review assignment** opens the full record in Skills. Stay in this review for the next step. Keep earlier attempts with their original revisions.',
      cues: [
        'Choose Skills. Two rows can belong to one person. Count the tasks each person needs to demonstrate.',
        'Ari’s first target is Set the jig. A jig holds the clip in position while it is checked.',
        'For this target, Ari was assessed on revision 2. Check the station, shift and required level as well.',
        'Recheck due now calls for fresh evidence. Ask a trainer to observe Ari using the revised instruction.',
        'The second target also belongs to Ari. It covers measuring the gap.',
        'This target has a current check. Review Ari’s evidence before asking for a repeat.',
        'Find employee opens the person’s record in Skills. Review the evidence there before recording any assessment.',
        'Now check Courses. Ari also has an unfinished lesson on an earlier version of the instruction.',
        'Read the assignment title with Ari’s name. Here the course covers starting a shift at Bay 4.',
        'Course revision 1 identifies the training plan. The clip instruction has its own revision numbers.',
        'Check the due date with the trainer before changing the assignment.',
        'Review assignment would open the training record. Stay here to check the paper copies next.',
      ],
    },
    {
      title: 'Find the right set of numbered pages',
      detail:
        'Choose **Paper copies**. At Bay 4 the blue clipboard shows **Posted at station** and the red binder shows **Issued · Placement unconfirmed**. Use **Find copy** on the blue row. Compare the complete copy number, location, revision, language and page count. The reference PDF keeps the old wording.',
      cues: [
        'Choose Paper copies to locate two numbered sets from revision 2.',
        'Only tracked copies appear here. Check the station for ordinary printouts too.',
        'The red binder has a copy ending in 4B71. Read the full number before handling it.',
        'Issued means the file was registered. Someone still needs to find out whether this set ever reached the binder.',
        'Our shift note names the blue clipboard beside the gauge. Its number ends in 4B17, with those digits reversed.',
        'Posted at station means someone recorded placement. We still need to check the clipboard in person.',
        'Choose Find copy for the blue clipboard. The complete number carries over.',
        'The search already contains the number. Keep it there so the red binder cannot be mistaken for this record.',
        'Check the location again. Bay 4 has more than one place where paper can be kept.',
        'Read the copy number from start to finish. This set should contain two pages in English.',
        'The record still says revision 2. Replace means there is a newer instruction to review.',
        'The file preserves the old pages. Saving this PDF would give you revision 2 again.',
        'This file preserves the old pages. A saved file from here would still show the old measuring method.',
        'Cancel without saving. A replacement must come from the current approved steps.',
      ],
    },
    {
      title: 'Visit the clipboard before recording anything',
      detail:
        'If all you have is the register, choose **Cancel**. Go to Bay 4 and find the blue clipboard beside the gauge. Compare the full number on each sheet, INS-10, revision 2, English and both page numbers. Remove both matching pages and keep them out of use according to local procedure. Stop and report missing or mismatched pages. Leave the red binder for a separate check.',
      cues: [
        'Open Copy history and print settings. Find out who last handled this set.',
        'Robin issued the PDF. There is no record of placement until the next entry.',
        'Sam recorded placement. Read the note for a more precise location.',
        'Both pages were posted beside the gauge. That gives us a place to look.',
        'Choose Withdraw copy to read what the register needs. We have only looked at a screen so far.',
        'The form asks you to remove the paper first, or explain why it was never posted.',
        'Cancel. The placement entry cannot tell us where those pages are today.',
        'Ask the team to set the old copy aside. Find the blue clipboard beside the gauge at Bay 4.',
        'Match the full number on each page to this line. Check the language and find pages 1 and 2 of 2.',
        'Confirm INS-10 and revision 2 on each page. If anything is missing or different, stop and tell the supervisor.',
        'For this practice visit, both pages match. Take them down and return them to document control. Keep them out of use.',
      ],
    },
    {
      title: 'Record one withdrawal and check the history',
      detail:
        'After the simulated visit, **Refresh** the record and match the full number again. Choose **Withdraw copy**, describe exactly what happened, then **Record withdrawal**. Keep **Include withdrawn** selected to see the old set. Verify the new history entry and the original placement. Do not report a replacement that has yet to be posted.',
      cues: [
        'Refresh the register. Someone else may have updated it during your visit.',
        'Check that the selected set still needs replacement. If it is already withdrawn, review the history instead.',
        'Match the whole number one last time. The red binder needs its own visit.',
        'In this practice case the old set is now off the clipboard. Reopen Withdraw copy.',
        'Describe the pages you removed, where you found them and where they went. Keep to what you saw.',
        'Choose Record withdrawal once. This updates the practice register for the blue clipboard only.',
        'Wait for Withdrawn on this set. The old entry remains available to anyone checking the record.',
        'Include withdrawn keeps the old number visible. Choose this option when tracing an earlier sheet later.',
        'Reopen the history and compare the new entry to the earlier placement.',
        'Read back your note. Both pages came down. This entry says nothing about posting a replacement.',
      ],
    },
    {
      title: 'Prepare a replacement without issuing it',
      detail:
        'Open **Current steps** and check that revision 3 is still approved. Choose **Print preview** and **Track a paper copy**. Enter the location, then stop before **Review PDF**. Choose **Print settings**, then **Back to steps** to leave without issuing a copy. For a real replacement, review every page, issue the checked PDF, print the new set, verify the number on every page and post it in the right place before confirming placement.',
      cues: [
        'Choose Current steps to return to the live instruction for this station.',
        'Confirm INS-10 revision 3 is still approved before preparing any new paper.',
        'Open Print preview. An ordinary printout would be missing from the register.',
        'Choose Track a paper copy for the new set. A replacement gets its own number.',
        'Read the instruction, revision and language before entering the destination.',
        'Give the next shift a precise place to look. Enter the bay and the colour of the clipboard.',
        'Review PDF is the next step. Check every page before issuing. We will stop here without creating the file.',
        'After issue, print the new set and check the number on every page. Post it before confirming placement.',
        'Return to Print settings. No new copy has been issued.',
        'Choose Back to steps to leave the preview without printing.',
      ],
    },
    {
      title: 'Hand over the work that remains',
      detail:
        'Choose **Check who is affected**, then **Refresh**. Only the red binder remains under **Paper copies**. Confirm what happened to that set with its issuer. Agree who will report back about Bay 8, both open checks, Ari’s assessment and the open lesson. Speak to those people directly. This review sends no messages.',
      cues: [
        'We still owe Bay 4 a replacement. Check who is affected again.',
        'Refresh the lists before giving the next shift an update.',
        'Paper copies is down to one. Check the remaining location instead of relying on the count.',
        'The red binder still needs a visit. If the set never went up, confirm that with the issuer and document why.',
        'Ask the Bay 8 owner to review the link. Give the shift lead both check dates and operation numbers.',
        'Ask the trainer about Ari’s jig check and open lesson. Arrange the handoff yourself. This review sent no messages.',
        'Close the panel. The only change was the withdrawal of the old blue set in the practice register.',
      ],
    },
  ],
  practice:
    'The blue clipboard has page 1 marked 4B17 and page 2 marked 4B71 at the end of the copy numbers. Should you withdraw the blue set? What else needs attention before the shift changes?',
  check:
    'Stop and tell the supervisor the numbers differ. Keep those pages out of use and account for both complete sets before recording what happened. Check the Bay 8 link, Morgan’s missed check, Jo’s unfinished one, Ari’s jig assessment and open course, and the replacement for Bay 4.',
  outcome:
    'One simulated withdrawal remains in the blue clipboard history. The red binder, Bay 8 link, both work checks and training records still need follow-up. No replacement was issued or printed.',
  warning:
    'These numbers and people are invented. Use approved instructions for the actual job. If pages, revisions or assigned work disagree, stop and ask the responsible supervisor before proceeding.',
  tip: 'Read the full number on every sheet. If the register looks empty, check the search and choose Include withdrawn. A normal printout has no tracked entry.',
  related: [
    'course-station-author',
    'course-procedure-training',
    'course-checks',
    'course-training',
  ],
});
