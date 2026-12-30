import { prepareCourse } from './course';

export const stationAuthorCourse = prepareCourse({
  id: 'course-station-author',
  page: 'procedures',
  title: 'Turn an old note into a bilingual work instruction',
  summary:
    'Make a two-step guide for the Bay 4 fixture. Add a picture and a cover, reuse checked Spanish text, review both languages and prepare two printed copies.',
  terms:
    'worked example full tutorial SOP station guide document import text photo warning critical instructions revision language bilingual translate translation English Español Spanish fixture cover sheet INS-25',
  needs: ['supervise:procedures'],
  chapters: [
    {
      title: 'Read the old note first',
      detail:
        'A fixture holds a part in place. A slide moves along it. In this practice job one blue line shows that the two pieces line up. A second check makes sure the right clip is in the bin. Open **Procedures**, check the station and search for these checks before creating anything. When an existing instruction covers the same work, choose **Create revision** instead. This job needs its own station card, so select **New procedure**.',
      cues: [
        'A note says “match the blue marks.” Which marks? Help the next person set up Bay 4 without guessing.',
        'Check the existing instructions first. Two different instructions for one job can put the wrong one at the station.',
        'Search for the exact part number, including its dash. Here we need CLIP-24.',
        'There is already a check for clip spacing. We can borrow its approved wording for the bin label later.',
        'Our job is a separate fixture setup. Choose New procedure. A correction to an existing check would use Create revision.',
        'Give the new instruction its own ID. The printed station code will use INS-25.',
        'Name the work people will do. A fixture is a tool that holds something in place.',
        'Bay 4 tells the reader where this instruction belongs.',
        'Match the label on the bin. Keep each digit and the dash.',
        'Start in English. The source language is the original you’ll compare every translation against.',
      ],
    },
    {
      title: 'Import the useful sentence',
      detail:
        'Choose **Import files** and select the local practice file. Keep the real original. Read the result before adding it to the draft. Set the step title to **Match the blue marks**, say where both marks are, and describe how a correct result looks. Use **Review 1 step**. Check the numbers, warnings and pictures against the file. Fix any gaps, tick the confirmation, then choose **Add 1 step to draft**.',
      cues: [
        'Import a local copy of the old note. Reading the file leaves the original alone.',
        'We chose bay-4.txt. If the imported words look wrong, check the original before continuing.',
        'Give step 1 one job. “Match the blue marks” fits on a heading.',
        'Say where each mark is. One sits on the fixture and the other on the moving slide.',
        'Describe a pass so someone else could spot a problem. These marks should form one straight line.',
        'Use Review to compare the proposed step with the original file.',
        'Pause here. Read the step and look for missing warnings, numbers or pictures. Go back if something is wrong.',
        'Confirm only what you have checked. This confirmation lets you add the step to your draft.',
        'Add the reviewed step. The station still uses its existing instructions.',
      ],
    },
    {
      title: 'Show what a pass looks like',
      detail:
        'Read the warning aloud. If a mark is missing, what should the operator do? Add a clear photo with a description. A picture in an instruction shows how the part should look. **Require a photo of the result** asks the person doing the job to take another picture as proof. For this example choose a pass check and leave the extra photo optional.',
      cues: [
        'Check the first step. The words you reviewed should now be in the editor.',
        'Tell the reader when to stop. We’ll make this warning more specific during review.',
        'Could someone tell a close miss from a pass? The two marks must meet.',
        'Attach a clear example. The blue marks should stand out against the two surfaces.',
        'Describe the important part of the picture. A file name won’t tell anyone what to look for.',
        'This practice job treats alignment as critical. Mark it so the operator must record a check.',
        'Marking a critical step sets a pass check. A measured limit would need a measurement instead.',
        'Leave the extra photo unchecked. The example stays on the page, and the operator can record a result without taking a picture.',
      ],
    },
    {
      title: 'Add the bin label check',
      detail:
        'Use **Add step** for the bin label. Describe what to compare and which code counts as a match. Keep the warning with this step. The approved Spanish wording in **INS-10** can help if the English wording is the same. A change such as CLIP-25 would need its own translation. Never change the real part number to force a match.',
      cues: [
        'Give the bin check its own step so the reader knows what comes next.',
        'Call this step Match the clip. Use a verb so the job is clear.',
        'A part with no label needs to be set aside in this example. Don’t let a missing label count as a match.',
        'Use the instruction from the approved clip check. Tell the reader exactly where to find the number.',
        'The reference is CLIP-24. CLIP-25 would be the wrong part even if it fits.',
        'Require a result for the label too. A picture alone cannot prove which bin the clip came from.',
        'Check the order before translating. Our practice station checks alignment first, then the label.',
      ],
    },
    {
      title: 'Keep the cover accurate',
      detail:
        'Open **Print settings for this revision** and add a cover sheet. Put the purpose in your own words. Under **Safety**, use a step excerpt. Change that step’s warning and compare the old text with the new text. **Replace with excerpt** makes the cover agree again. Always keep essential safety information in the step, where every approved language can carry it.',
      cues: [
        'A short cover can explain which fixture the instruction applies to. Open the paper settings.',
        'Add a cover page for the printed packet.',
        'Say where the procedure applies. Keep the purpose short so the first action stays easy to find.',
        'For the safety note, copy a warning from the step itself.',
        'Use excerpt links the note to its source. This way a changed warning is easier to spot.',
        'The cover currently says “either mark.” Someone new to Bay 4 might ask which marks.',
        'Add the word “blue” to the step. We want the reader to know exactly what to look for.',
        'Read the cover again. The old wording is still here so you can compare the change.',
        'Replace the excerpt only after checking that you chose the right step.',
        'Now both warnings mention the blue marks. Keep the warning in the step for people who read it in Spanish.',
      ],
    },
    {
      title: 'Borrow only reviewed words',
      detail:
        'Select **Add language** and search for Spanish. Confirm **es**. In **Reuse approved translations**, choose **INS-10** revision 3. Each suggestion needs an exact match to a blank field in your new draft. Compare both columns. Check the part number and any warning separately before selecting the four text fields for step 2. Choose **Add selected text to draft**. This fills the blanks. A supervisor still needs to review the translation.',
      cues: [
        'Write both languages in one revision. A change to a step belongs with its translations.',
        'Type the language name. Espanol also finds Español when your keyboard has no ñ key.',
        'Confirm es for Spanish. The original English text stays in place for comparison.',
        'The clip check already has approved Spanish wording. Look for the matching sentences.',
        'Open INS-10 revision 3. Check the source ID and revision before using any suggestions.',
        'The label check was step 1 there. It’s step 2 here. The wording is what matches.',
        'Read the warning in both languages. Does each one tell you to set an unmarked part aside?',
        'The instruction says to look at the bin label. The Spanish copy should point to that same label.',
        'Read the code in both columns, character by character. Both must say CLIP-24.',
        'These four are correct. You can tick just one when the others need more work.',
        'Add the selected words. This fills matching blanks. A supervisor still needs to review the new instruction.',
        'Check that the result landed under the correct step and kept the dash in CLIP-24.',
      ],
    },
    {
      title: 'Write the missing Spanish',
      detail:
        'Choose **Next blank** to find an empty translation. Use **Ctrl + Enter** to move forward while typing. Translate the task, warning, action, expected result and photo caption. In this example the guide and slide must line up. The picture and the required check are shared. Ask a qualified reader to check the meaning even when the counter says every field is filled.',
      cues: [
        'Next blank finds a field you still need to write. There was no approved match for our new fixture instructions.',
        'Start with the job title. Keep CLIP-24 so the reader can match the same bin.',
        'Ctrl + Enter jumps to the next blank. Read the English title beside it.',
        'Write a short action for step 1. “Alinear las marcas azules” means line up the blue marks.',
        'Carry over the stop instruction. Missing either blue mark is a reason to stop.',
        'Name the guide and the slide. Have someone familiar with the station check the shop terms.',
        'The result should still describe one straight line. No numbers or tolerances have changed.',
        'Translate the picture description. Both readers see the same picture.',
        'Every required field is filled. The counter tells you about missing words. A person checks whether the words are right.',
        'For longer instructions you can work in Excel. Use this revision’s workbook and edit only the Translation column.',
      ],
    },
    {
      title: 'Save a draft and read it as an operator',
      detail:
        'In **What changed?**, explain which part and station this instruction covers. Confirm the reviewer count for your shop. Choose **Save draft**. Verify the private revision number and check the picture, warning, pass condition, bin code and cover. A saved draft is still private. At an actual station, follow your company’s approval policy.',
      cues: [
        'Write a useful history note. A future reader should know which job changed.',
        'The practice example needs one supervisor. Use the number of reviews your own process requires.',
        'Save a draft to see the page as a reader will see it. A draft cannot replace an approved instruction.',
        'Look for Private draft. If you see a message about a changed source, go back and check the excerpt.',
        'Read the photo on screen. Can you see both marks at the same time?',
        'Check the updated stop rule above the action. Both blue marks must be there.',
        'Read the pass condition out loud. The marks must form one straight line.',
        'Now check step 2. An unmarked part has to be set aside.',
        'Compare the expected bin code to the part number. The final digits are 24.',
        'Check the saved cover as well. The purpose names the left slide, and the warning now specifies blue marks.',
      ],
    },
    {
      title: 'Review both languages before approval',
      detail:
        'Only the people responsible for review should sign. In the practice example Robin is authorized to check both languages. After confirming English, look at **Still to review**. Choose **Spanish** and check the same steps, including the warning, photo caption and CLIP-24. Return the draft with a note if you find a mistake. Sign only the work you checked.',
      cues: [
        'Robin reviewed the complete English instruction. Checking this box confirms only that language.',
        'Still to review lists Spanish. One checkbox cannot approve both versions.',
        'Choose Spanish. Match the revision number before comparing the text.',
        'Read the Spanish title. The job and part number must be the same.',
        'This warning still tells the reader to stop when a blue mark is missing.',
        'Check that the translated caption explains the same image.',
        'The expected result should still be one straight line.',
        'Read the second warning. It keeps the rule about unidentified parts.',
        'Here is the reused sentence. Check the number once more before signing.',
        'Robin has checked both languages. If you cannot review a language, ask someone qualified to help.',
        'Write down what you checked. If something is wrong, explain it and return the draft for correction.',
        'In the practice example all checks passed. Approve this revision.',
        'Look for the approval message. Revision 1 can now be opened at the station.',
      ],
    },
    {
      title: 'Check both printed copies',
      detail:
        'Open **Print preview** and choose **All approved languages** under **Copies to print**. Read the station, ID, revision and warnings on each copy before printing. The cover notes stay in the language they were written in. The Spanish reader should see the translated warning on the actual step. Leave the practice job in preview so no duplicate paper goes to the station.',
      cues: [
        'Open Print preview. This does not send a job to a printer.',
        'Select All approved languages to prepare one English and one Spanish copy.',
        'Check the count. To get an editable Word file, choose a single approved language.',
        'The first cover carries the purpose you saved in English. Check the station and slide.',
        'The English warning is also on the step. A reader can see it while doing the job.',
        'The Spanish cover flags the original notes. They have no separate approved Spanish translation.',
        'Look at the Spanish step. The stop instruction is right here in Spanish.',
        'Final check. Both copies use the same part number and revision.',
        'On a real job, use Print or save PDF after checking the copies. This practice run stops in preview.',
      ],
    },
  ],
  practice:
    'Suppose Bay 4 changes to CLIP-25. Which fields and translations would you check? Which warning belongs on both steps and paper if a mark is missing?',
  check:
    'Keep the approved CLIP-24 instruction intact. Use a new instruction for a different job, or a new revision for a change to this job. Check the part link, title, label, expected result and both translations. Keep the stop rule in the alignment step in both languages, even with a cover.',
  outcome:
    'INS-25 has one approved revision with two steps in English and Spanish. The cover quotes the corrected warning. The preview shows two copies. No work was recorded or page printed.',
  warning:
    'This practice example uses invented instructions. Use your own shop’s authorized reviewers, safe procedures and current limits. Have each translation checked by someone who understands the job and the language.',
  tip: 'A green light to save does not tell you a translation is correct. Point to the part, the warning and the pass condition on both copies. They should describe the same job.',
  related: ['setup-procedures', 'use-procedures', 'course-procedure-training', 'course-checks'],
});
