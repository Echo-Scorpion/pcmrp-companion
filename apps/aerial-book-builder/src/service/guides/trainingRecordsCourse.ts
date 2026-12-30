import { prepareCourse } from './course';

export const trainingRecordsCourse = prepareCourse({
  id: 'course-training-records',
  page: 'skills',
  title: 'Share a course and file signed training records',
  summary:
    'Practice three supervisor jobs. Revoke a private lesson link, save an assessment signed on a tablet and match certificates for two employees named Sam.',
  terms:
    'full course supervisor Skills assignments private course link email training text message draft revoke learner paired device phone tablet signatures trainer operator assessment grade certificate PDF batch upload match retry',
  needs: ['supervise:skills'],
  chapters: [
    {
      title: 'Share one private lesson',
      detail:
        'Open **Production → Skills → Assignments**. Find **Sample Learner** and check the **Gauge check** row. Choose **Course link → Create link**. The learner needs their own linked Windows account. **Copy private link** lets you paste into a private message. Here, use **Email**, enter **sample+team@example.invalid** and choose **Open draft**. Who checks the recipient? You do that in your chosen app, where you also control Send. Leave this practice draft unsent. Choose **Revoke → Revoke link** in Companion. Can you still see the assignment?',
      cues: [
        'Open Skills under Production as a supervisor. We’ll practice sharing one lesson with one learner.',
        'Choose Assignments to see who still has work to finish on each course.',
        'Find Sample Learner and Gauge check together. Check the employee ID and course revision.',
        'Choose Course link on that row. The learner will need their own linked Windows account.',
        'Choose Create link. Check when it expires before deciding how to share it.',
        '“Copy private link” lets you paste into a private message. We’ll leave the link on screen.',
        'Choose Email to prepare a message. We’ll use a practice address and leave the message unsent.',
        'Check sample+team@example.invalid carefully. Keep the plus sign and the word team in this practice address.',
        'Choose Open draft. This exercise simulates opening a message in your preferred email app.',
        'The draft opened. Check the recipient in your email app before using Send. This test sent nothing.',
        'Suppose you picked the wrong learner. Choose Revoke to stop access through this link.',
        'Read the warning and choose Revoke link. The old link will stop working.',
        'Create link is available again. Sample Learner still has the original Gauge check assignment.',
      ],
    },
    {
      title: 'Review the result together',
      detail:
        'Start a separate example in **Skills → Matrix**. Open Eli Sample’s **Not assessed** cell for **Inspect clip**. Eli worked independently at fixture 9. Set **Assessed level** to **3**, enter **2027-12-20** for expiry and describe the observation in **Training evidence**. Choose **External certificate** under **Evidence type**, enter the **Trainer or provider** and attach **permit.png**. Choose **Sign on a phone or tablet**. Read back the name, level, dates and evidence before **Make phone code**. What must match on both screens before anyone signs?',
      cues: [
        'Start a separate practice case in Skills. You’ll record a demonstration by Eli Sample.',
        'Find Eli Sample in the matrix and open the Not assessed cell under Inspect clip.',
        'Choose assessed level 3. Eli completed the inspection independently, which supports this level.',
        'Enter 2027-12-20 under Expires on. Check this date against the practice permit.',
        'Read the written observation in Training evidence. Fixture 9 tells the next reviewer where Eli worked.',
        'Set Evidence type to External certificate so you can include the supporting permit.',
        'Check Trainer or provider against the permit. This field identifies who provided the evidence.',
        'Check that permit.png appears beside the attachment control before asking Eli to sign.',
        'Choose Sign on a phone or tablet and read the proposed result together.',
        'Choose Make phone code when the details agree. A new code cancels your previous request.',
        'Keep the QR code private. Remember 7040 for comparison when you scan with the work tablet.',
      ],
    },
    {
      title: 'Collect two signatures',
      detail:
        'Use the same approved supervisor sign-in on the computer and the shared work tablet. Stay with Eli and keep your password private. After scanning, check **Eli Sample**, **Inspect clip**, **Independent**, the expiry date and **7040** together. Close the code if anything differs. The trainer signs for the observation. Eli signs as the operator who reviewed the result. Each draws their own mark. Check **We both reviewed this result**. Try **Clear drawing** under Eli’s signature. What changed? Have Eli sign again, confirm the review together and choose **Send both signatures**. Keep the desktop assessment open.',
      cues: [
        'After the staff scan, find Eli Sample on the tablet. Keep the same supervisor signed in.',
        'Read Inspect clip aloud together so Eli can catch a mix-up before signing.',
        'Independent means level 3. Check that it matches the demonstration and confirm the expiry date.',
        'Compare 7040 with the computer. If the numbers differ, close the code and start again.',
        'As trainer, draw your own signature to confirm the observation you reviewed with Eli.',
        'Hand Eli the tablet. Eli signs under Operator signature to acknowledge reviewing this result.',
        'Once you agree, check “We both reviewed this result”. Can Eli still correct a drawing?',
        'Try Clear drawing under Operator signature. Watch what happens to the trainer’s drawing.',
        'The trainer’s mark remains. The review box clears because the pair of signatures changed.',
        'Give Eli the tablet again to draw a fresh signature in the operator space.',
        'Read the result together again. Check “We both reviewed this result” for the new pair.',
        'Choose Send both signatures once. The tablet transfers the drawings to the open assessment.',
        'Both signatures received confirms the transfer. You still need to save Eli’s grade on the computer.',
      ],
    },
    {
      title: 'Save the assessment',
      detail:
        'Return to the open desktop dialog and choose **Check phone**. Look for **Both signatures received** and compare the two names. Check **I verified this evidence** only after reviewing the observation, permit and result. Choose **Record assessment** once. Reopen Eli’s **Meets target** cell. Which two signatures should be there? If the code expired before transfer, close it, review the details and collect both signatures again.',
      cues: [
        'Return to the computer and choose Check phone to review the transferred signatures.',
        'Look for Both signatures received here too. Match the trainer and operator names to the people present.',
        'After checking the permit, observation and assessed level, select “I verified this evidence”.',
        'Choose Record assessment once. Wait for the computer to confirm that the assessment was saved.',
        'Find Meets target in Eli’s Inspect clip cell. Open it to check the saved record.',
        'Check the saved trainer signature beside the observation. Does it belong to the person who witnessed the work?',
        'Check Eli’s operator signature too. Both people’s marks now belong to this assessment.',
      ],
    },
    {
      title: 'Check five certificate files',
      detail:
        'Start the third practice case in **Skills → Matrix → Upload certificates**. Use **Choose PDFs** to select five files. Two people named Sam have the skill **Verify slot**, code **GAUGE**. The certificates show different employee IDs and the same assessment date. A filename like **E-18__GAUGE.pdf** suggests a match using two underscores between the IDs. Check the date and version of the latest assessment. Set aside the duplicate, the invalid PDF and the record with a certificate already on file. Open **Review PDF** for E-18. Check **Reviewed** only after comparing the document with the row.',
      cues: [
        'Open Skills for a third practice case. Two people named Sam need certificates filed against existing assessments.',
        'Choose Upload certificates from the matrix. Attaching evidence keeps the existing grades and signatures unchanged.',
        'Use “Choose PDFs” to select five practice files together. Which ones belong on these records?',
        'E-18__GAUGE.pdf suggests Sam E-18 and Verify slot. Check the skill code GAUGE and assessment date.',
        'See Duplicate PDF beside copy.pdf. Keep the original row and leave this extra copy aside.',
        'The file bad.pdf shows Invalid PDF. Ask for a readable original before trying that file again.',
        'E-20 already has a certificate on file. Leave that record alone while you check both Sams.',
        'Choose Review PDF on the E-18 row to check the document behind the suggested match.',
        'Check Sam, E-18, Verify slot and December 24 against the matching row above the preview.',
        'Check Reviewed for E-18. That selects one file for attachment when you finish the batch.',
      ],
    },
    {
      title: 'Match and retry the right record',
      detail:
        'The filename **external.pdf** gives no employee ID. Open **Choose a training record**, search for **E-19** and select Sam’s **Verify slot** record. Use **Review PDF** and compare the name, ID, skill and date on the certificate before checking **Reviewed**. Choose **Attach reviewed PDFs** with a count of **2**. If E-18 shows **Attached** and E-19 shows **Check the file and retry**, which row still needs attention? Keep the original match and retry with a count of **1**. After both succeed, use **Back**, reopen Sam E-19’s cell and choose **View certificate**.',
      cues: [
        'The second certificate is external.pdf. No match means you need to identify its training record.',
        'Open “Choose a training record” on this row to find the correct assessment manually.',
        'Search for E-19 in “Employee, skill or SOP”. Both employees share the name Sam.',
        'Select Sam E-19 under Verify slot. Check the skill and date before continuing.',
        'Choose Review PDF for E-19 to compare the selected record with the original file.',
        'The second PDF says E-19. Compare the name, skill and date with the row you chose.',
        'Check Reviewed on the E-19 row. You should now have two files ready.',
        'Choose Attach reviewed PDFs with a count of two. Watch each row for its own result.',
        'E-18 shows Attached. Leave this successful row alone while you check the next one.',
        'E-19 says Check the file and retry. Confirm the original file and employee still match.',
        'The button now counts one file. Choose Attach reviewed PDFs to retry just E-19.',
        'E-19 now shows Attached too. Both certificates are filed despite the interruption on the second row.',
        'Use Back to return to the matrix and check the record another supervisor would see.',
        'Find Sam by employee ID E-19 and open the cell for Verify slot.',
        'Choose View certificate in the saved assessment. Which of the two practice documents should appear?',
        'The reopened PDF shows E-19 and Verify slot. The original assessed level stays in place.',
      ],
    },
  ],
  practice:
    'You reopen the three practice cases. Sample Learner still has Gauge check after the link was revoked. Eli’s tablet says Both signatures received. The batch shows E-18 attached and E-19 waiting for a retry. Which actions remain, and how will you know each job is finished?',
  check:
    'Leave the practice email unsent. Revocation stops the link and keeps the assignment. Check that **Create link** is available again. For Eli, choose **Check phone**, verify both names and the evidence, then **Record assessment**. Reopen **Meets target** and find both signatures. Retry just E-19 with the count at one. Open **View certificate** for E-19 and find Sam, E-19 and Verify slot on the PDF.',
  outcome:
    'The sample link is revoked, Eli’s saved assessment shows both signatures and each Sam has the correct certificate. Adding a PDF preserves the existing result and grants no new approval.',
  warning:
    'All people, addresses and files are fictional. Keep private links and pairing codes on approved devices. Each signer must draw their own signature. Stop if the person, code or evidence differs.',
  tip: 'Jump to **Save the assessment** after a tablet handoff or **Match and retry the right record** when only one file needs another attempt.',
  related: ['course-training', 'overview-skills', 'use-skills'],
});
