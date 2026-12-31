import { prepareCourse } from './course';

export const procedureCourse = prepareCourse({
  id: 'course-procedure-training',
  page: 'procedures',
  title: 'Teach a clip check and follow a failed part',
  summary:
    'Turn a vague instruction into a picture and a measured check. Release it, assess Jules and follow one clip from a failed reading to a fresh pass.',
  terms:
    'full course worked example visual SOP work instruction revision approvals training skills qualification re-verify inspection recurring task hold recheck evidence INS-10 J-55',
  needs: ['skills', 'supervise:procedures', 'supervise:skills'],
  chapters: [
    {
      title: 'Find the missing detail',
      detail:
        'In **Procedures**, Morgan searches for **INS-10** and opens **Verify clip spacing**. Match revision 2, Bay 4, part CLIP-24 and the Inspect operation. The old instruction says to measure the clip. Could two people put their gauges on different faces and both think they followed it? Keep the same procedure ID and choose **Create revision** so the station can keep its approved copy during review.',
      cues: [
        'Would you accept a 14.01 mm gap? Start in Procedures with Morgan. We’ll follow one practice clip through Bay 4.',
        'Search for INS-10. A station can have several checks with similar titles.',
        'Open Verify clip spacing. Morgan has permission to revise the instructions for Bay 4.',
        'Read the ID, revision and status together. Revision 2 is approved for use.',
        'Match the part and operation. This gap belongs to CLIP-24 at Inspect.',
        '“Measure the clip” leaves a question. Where should the gauge touch?',
        'The old step already says 12 to 14 mm. We need a clearer method and a place to record the number.',
        'Choose Create revision. A second ID would make the two versions harder to trace.',
        'The ID stays fixed. Keep the title and station because the job is the same.',
      ],
    },
    {
      title: 'Show the setup with a picture',
      detail:
        'Give step 1 a short title. Put the stop condition in **Warning** before the action. Pair a clear instruction with something a learner can see. Choose **Photo** and use an approved picture of the correct setup. Describe the alignment in words, then choose **Good example**. Add **Key points** for a detail people often miss. This picture teaches setup. It cannot prove what any particular clip measured.',
      cues: [
        'Split setup from measurement. Give the first step a title a new worker can find quickly.',
        'Put the reason to stop first. A wrong label means we could be using the wrong limits.',
        'Name the slide and fixture. Tell the reader exactly what to do with the marks.',
        'What should success look like? The label matches and the marks make one straight line.',
        'Choose Photo. Use a close view that shows both sides of the join. This example uses a practice diagram.',
        'Describe what to look for. “Fixture picture” would leave the learner guessing.',
        'Choose Good example. The picture shows the setup to copy before measuring.',
        'Add Key points for the small detail that an experienced worker checks automatically.',
        'Explain how to spot a bad setup. Even a small sideways step breaks the line.',
      ],
    },
    {
      title: 'Turn the limit into a required reading',
      detail:
        'Choose **Add step**. Name the two inside faces in the instruction and write an expected result with units. Choose **Measurement** under **Required check** and enter **12**, **14** and **mm** in separate fields. The text teaches the rule and the check tests a reading against it. Check both against the approved specification. A value equal to either limit is inside this practice range.',
      cues: [
        'Add step 2. The first step shows how to get ready. This one captures the result.',
        'Name the action. This title will appear beside the saved measurement in the check history.',
        'Say what to do if the reading falls outside the limits. Give that instruction before the reading.',
        'Answer the earlier question. Measure the gap between the two inside faces of the clip.',
        'Spell out the units and the edges. Exactly 12 and exactly 14 both pass here.',
        'Choose Measurement so the worker enters a number. A pass or fail alone would hide how close it was.',
        'Enter 12 for the smallest allowed gap. Use the approved limit for this part.',
        'Enter 14 for the largest allowed gap. A reading of 14.01 is already over.',
        'Use mm for millimetres. Read all three fields back against the words above them.',
        'Leave this off for the practice check. A required result photo would be separate from our setup picture.',
      ],
    },
    {
      title: 'Send revision 3 to River',
      detail:
        'Write a useful **What changed?** note. Select **Reassess linked skills after approval** because the new setup and recording method need a demonstration. Set the required reviews to match your process. Here one named supervisor signs. Choose **Choose who must sign**, pick River and use **Save draft**. Check for draft revision 3, River waiting and revision 2 still current. The saved draft now appears in River’s approvals.',
      cues: [
        'Write the change a reviewer should test. Keep the old and new measuring limits easy to compare.',
        'This example needs one supervisor. With two, the first signature leaves the revision waiting for a different supervisor.',
        'Choose reassessment. People trained on the old method need a chance to show the new one.',
        'Select Choose who must sign. We want a named supervisor to check the change.',
        'Select River. Ask someone who can compare the instruction with the approved specification.',
        'Save draft puts the new copy in River’s Approvals list. Wait for the revision number.',
        'Revision 3 is private. Check that the draft says zero of one reviews complete.',
        'Bay 4 still uses revision 2. Keep the earlier copy in use until the new one is approved.',
        'River is waiting to sign. Morgan can see the draft but cannot sign for River.',
      ],
    },
    {
      title: 'Compare the two revisions',
      detail:
        'With a separate sign-in, River opens **Procedures** and chooses **Approvals**. Open INS-10, expand **Revision history and comparison**, and choose **Compare with 2**. Read both copies. Check which steps changed and which limits stayed the same. Close the comparison and enlarge the image. Can a new person identify the slide, the fixed mark and the direction of alignment without asking Morgan?',
      cues: [
        'Now River is signed in. Open Procedures to review Morgan’s draft.',
        'Choose Approvals to narrow the list to reviews waiting for this person.',
        'Open Verify clip spacing. Match the Bay 4 station before signing anything.',
        'Read the draft number again. A later save could have changed what River needs to review.',
        'Open Revision history and comparison. Use the change note as a list of things to check.',
        'Choose Compare with 2 to put the current and proposed methods side by side.',
        'Read from revision 2 to 3. The setup changed and a separate measurement step appeared.',
        'Close the comparison. Review the whole instruction in the order Jules will see it.',
        'Enlarge the picture. Can you find the fixed mark and the mark on the slide?',
        'Look across the gap. Both edges of each blue bar line up. That is what the slide should look like before measuring.',
        'Close the picture and read the warning before moving to the numbers.',
      ],
    },
    {
      title: 'Check the rule and release the instruction',
      detail:
        'Compare the warning, measuring faces and required range against the approved method. Use **Return for changes** with a specific note if any one of them is wrong. Otherwise confirm each language you reviewed, add a **Review note** if useful and sign. With one required review, **Approve revision** makes revision 3 current. Verify the status before teaching from this copy.',
      cues: [
        'Step 2 says to hold the clip outside the limits. Check that a learner knows when to stop.',
        'Match both numbers and the unit. A typo here could let the wrong part through even if the words are correct.',
        'River checked the English copy. If there are translations, review every language before signing.',
        'Write what you checked. A later reviewer should be able to follow your decision.',
        'If a value disagrees, explain the problem and return it for changes. A note alone cannot correct the form.',
        'Everything matches here. River gives the one required approval.',
        'Read the confirmation. This is when revision 3 becomes current at Bay 4.',
        'Look for approved next to the revision. This settles which instruction to teach. Who can carry it out?',
        'Back takes River to the procedure list. Next we’ll check the person’s training record.',
      ],
    },
    {
      title: 'Find the gap hidden by a full score',
      detail:
        'River also supervises **Skills**. Search the matrix for **INS-10**. Read the employee, station and shift across to the skill. Jules already has 3 out of 3 for Inspection. Open **Re-verify**. The previous observation was against revision 2 and this change called for a new demonstration. Keep the original record. A score can describe good work on an older method.',
      cues: [
        'Open Skills with supervisor access. River will check the person who will use this instruction.',
        'Search for INS-10. This finds training targets already linked to the procedure.',
        'Match Jules, employee E-18, to Bay 4 on the day shift. Read across to Inspection.',
        'Three out of three looks fine at first. Why does the same cell say Re-verify? Open it.',
        'Level 3 means independent. Jules needs to do the check without help.',
        'Compare the two revision numbers. Jules demonstrated revision 2. Revision 3 asks for a new assessment.',
        'The old observation on fixture A is still useful history. Leave it intact.',
        'Use Review instruction to show the approved method. Point to the aligned marks, then ask Jules to show you both inside faces.',
      ],
    },
    {
      title: 'Watch Jules do it without help',
      detail:
        'Show one example, then let Jules try on a different practice clip. Ask what to do if the gap reads 14.01 mm. Listen for a stop and a hold. Record the level Jules actually demonstrated. Use **Observed work**, the date and a concrete observation. If someone needed help, record that and arrange more practice. Verify the evidence against revision 3 and choose **Record assessment**. Reopen the cell to check both dated entries.',
      cues: [
        'On fixture B, Jules works alone, reads 13 mm and explains when to stop. Choose Observed work for this demonstration.',
        'Check the level even if it is already filled in. Choose Independent only when no prompts were needed.',
        'Use the observation date. An older assessment cannot show what Jules learned after this change.',
        'Name the person who taught the method. Companion also records who saved the assessment.',
        'Write what Jules did, the reading and how Jules handled the stop question. “Attended” would miss all three.',
        'Check the ID and revision on the confirmation. If they changed, open the instruction again before signing.',
        'Record the assessment. It tells us what Jules demonstrated on a practice clip.',
        'One target met on this page. This count covers the displayed people and skills.',
        'Open Meets target again to check the saved observation.',
        'Check fixture B against revision 3. The earlier entry for fixture A stays below it. We still need a result for the job.',
      ],
    },
    {
      title: 'Choose the worker and the approved copy',
      detail:
        'In **Procedures**, open **Track tasks** and **Assign task**. Select **INS-10** revision 3. Choose Jules and confirm Bay 4. The employee list checks access to Procedures. Use Skills to check the specific qualification. Write a brief reminder on the card so Jules knows when to measure a clip.',
      cues: [
        'Return to Procedures. The training record answers who demonstrated the skill. We need a check for job J-55.',
        'Open Track tasks. We need a separate result for the first clip on each of three days.',
        'Choose Assign task. Decide what must be checked and who will actually do it.',
        'Select INS-10. Check that the list offers the approved revision 3.',
        'Choose Jules. This list checks access to Procedures. The Skills record tells us what Jules demonstrated.',
        'Match Bay 4 with the station on the training record. A person can have different targets elsewhere.',
        'Write when to do the check. The approved procedure already explains how.',
      ],
    },
    {
      title: 'Schedule three checks for job J-55',
      detail:
        'Choose **Daily** and set March 12 through March 14 at 09:00 in the station time zone. Verify three checks. Enter **J-55** and check the Inspect operation. With a blank job Companion would create a station audit. Save once with **Assign task** and wait for confirmation. The supervisor can assign the check, but only the assigned worker can start and submit it.',
      cues: [
        'Choose Daily. Each date gets a separate result even though the same instructions apply.',
        'Set March 12 as the first due date. Check the shift calendar before assigning recurring work.',
        'Repeat through March 14. The last date counts too.',
        'Set the due time to nine in the morning. Allow time for the check before packing.',
        'Verify the station time zone. This schedule follows the local clock in Chicago.',
        'Count the dates before saving. March 12, 13 and 14 make three daily checks.',
        'Link J-55 so the history names this job. A blank job would create a station audit.',
        'Check the operation as well. The selected procedure supplies Inspect.',
        'Assign once. Wait for confirmation before looking for the first date.',
        'River can see the assignment. Only Jules can start and sign this check.',
      ],
    },
    {
      title: 'Start the right check for the right clip',
      detail:
        'Jules opens **Procedures** under a worker sign-in, then **Track tasks**. Open the due check and match the worker, station, date, job, operation and assigned revision. Stop and ask the supervisor if an assignment points to a different revision than expected. Choose **Start check** and enter the serial exactly, including any leading zeros, before recording a result.',
      cues: [
        'Now Jules opens Procedures under a worker sign-in. Watch for the smaller set of controls.',
        'Open Track tasks. Use the dated assignment to keep the result with the right job.',
        'Due soon is a reminder. Look for Bay 4, Jules and today’s date.',
        'Open check lets Jules inspect the details before starting.',
        'Match job J-55 and operation Inspect. Two jobs could use the same procedure.',
        'Check revision 3. If the assigned copy differs from the one you learned, ask before starting.',
        'Start check records a start. It still needs a reading and a signed result.',
        'Enter serial 000054 before recording anything. Keep all four leading zeros.',
        'Match CLIP-24 on the bin and line up the marks. This is the same picture Morgan added and River reviewed.',
        'Choose Next step. We can now check the gap between the inside faces.',
      ],
    },
    {
      title: 'Keep the 14.01 mm failure',
      detail:
        'Read the limits first. Enter the observed **14.01** in the mm result field. It exceeds the upper limit by 0.01 mm. Follow the stop instruction and keep the part aside. Explain what failed and identify the clip. Confirm your own work, then choose **Record failure and hold**. Check for **Failed · On hold** and contact the supervisor. The original reading belongs in history.',
      cues: [
        'Read the warning and limits first. If the gap is wider than 14 mm, stop and hold this clip.',
        'The gauge reads 14.01. Enter those digits exactly. Rounding to 14 would hide a failure.',
        'That is one hundredth of a millimetre over. Set this clip aside and keep the card red.',
        'Explain what you measured, which clip failed and where it went. Leave guesses about the cause out.',
        'Check the date and revision. Jules confirms doing the work even though the clip failed.',
        'Record failure and hold saves the reading. Replacing it with a better number would lose the evidence.',
        'Check for Failed and On hold. Good training can help someone catch a bad part.',
        'Contact the supervisor. Jules cannot resolve the hold from this account.',
      ],
    },
    {
      title: 'Resolve the hold without declaring a pass',
      detail:
        'River opens the held task in **Track tasks** and chooses **Review hold**. Read the failed step, serial and note. Investigate the issue and follow the approved response for the part. In this example River has verified the rework. Record what was verified and choose **Resolve hold for recheck**. Pause here. The hold has been resolved, but the card stays red while a fresh result is due.',
      cues: [
        'River returns under a supervisor sign-in to investigate the failure.',
        'Open Track tasks again. Use the assignment and date Jules reported.',
        'Choose Review hold on J-55. Read the actual result before deciding what to do.',
        'Check step 2, 14.01 mm, Jules and serial 000054 together. Make sure this is the same clip.',
        'River verified that this clip was reworked. Write what actually happened. Leave the original failure in place.',
        'Resolve hold for recheck lets the assigned worker measure again. It does not supply a passing reading.',
        'Read the saved message. River’s resolution is now attached to the failed result.',
        'Pause here. What colour should the card show now? It stays red until Jules saves a fresh pass.',
      ],
    },
    {
      title: 'Measure the same clip again',
      detail:
        'As Jules, choose **Refresh** if the task is open. Otherwise, in **Track tasks**, find the March 12 row marked **Check again** and choose **Open check**. Read the hold notes, then choose **Start recheck**. Match serial 000054 and repeat the setup. The result should be blank. Enter the fresh 12.50 mm reading, confirm the date and revision and choose **Save completed check**. Check the success message before showing green for March 12.',
      cues: [
        'Jules signs in again. If the task is still open on the bench, use Refresh to see the resolution.',
        'Reopen Track tasks. We want the same date, even though there are two future checks.',
        'Look for Check again beside J-55. Choose Open check on that row.',
        'Read what River verified. The history still shows the first measurement.',
        'Choose Start recheck. This creates a fresh attempt for March 12.',
        'Match serial 000054 again so both attempts can be traced to the same clip.',
        'Choose All steps. Check the label, line up the marks again and measure between the same faces.',
        'Check for an empty field first. The new reading is 12.50 mm, inside the allowed range.',
        'Add what changed for the reader who will compare these two attempts later.',
        'Confirm the date and revision once more. This signature belongs to the new measurement.',
        'Save completed check once. Wait for the saved result before changing the card.',
        'Completed applies to March 12. That card can turn green. The next two dates still need their own readings.',
      ],
    },
    {
      title: 'Prove what changed and what stayed',
      detail:
        'Choose **Back**. The board can show one completed check and one failed check for the same date. Open **Failed**, then **View evidence**. Find Jules’s passing value of 12.50 mm and the original 14.01 mm failure with River’s resolution. Both entries refer to serial 000054. Return to **Planned** and check that two more dates remain.',
      cues: [
        'Go back to the board. Where would you look for the first reading now that this date is complete?',
        'Completed shows one. A date with a fresh pass can still have a failure in its history.',
        'Choose Failed. We are looking for an earlier attempt on that same check.',
        'Open View evidence. The completed row still tells you that it previously failed.',
        'Here is the fresh pass. Match Jules, serial 000054 and 12.50 mm.',
        'The failed reading and River’s resolution stayed with the same serial. You can explain why there are two answers.',
        'Return to the board for one final check. Did today’s result change anything scheduled for tomorrow?',
        'Choose Planned. The other two dates still belong to Jules.',
        'Two checks remain. River approved the method, Jules demonstrated the skill and only one day has a passing job result.',
      ],
    },
  ],
  practice:
    'Pause when River resolves the hold. Can Jules turn the March 12 card green yet? Imagine a new reading of 14.00 mm. Decide whether it passes and which dates and records should change. Use the practice example on screen.',
  check:
    'Keep the card red until Jules performs and saves a fresh passing check. Exactly 14.00 mm meets the upper limit. Only March 12 turns green. The 14.01 mm failure and River’s resolution stay visible. The next two dates still need checks.',
  outcome:
    'INS-10 revision 3 is current. Jules has a new observation against that revision. The record for job J-55 shows both readings for serial 000054 and who resolved the hold.',
  warning:
    'These people, limits and results are fictional. Use the approved requirements for your part. Each person must use their own access and sign only for what they reviewed or did.',
  tip: 'Ask three separate questions. Which instruction was approved? What did the person demonstrate? What happened to this part on this date?',
  related: ['setup-procedures', 'use-procedures', 'setup-skills', 'use-skills'],
});
