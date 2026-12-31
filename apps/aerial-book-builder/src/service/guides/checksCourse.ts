import { prepareCourse } from './course';

export const checksCourse = prepareCourse({
  id: 'course-checks',
  page: 'procedures',
  title: 'Print a Kamishibai card and recheck a missed task',
  summary:
    'River schedules three mornings at Pack 2. Jules finds a tray missing from the packing cart. Follow the red card until a fresh count earns green, then see why Friday still shows up under Missed.',
  terms:
    'full course worked example Track tasks recurring checks station audit assign employee schedule weekdays Kamishibai red green two sided print QR scan due soon overdue missed deadline failed hold exception recheck completed late task history PK-07',
  needs: ['supervise:procedures'],
  chapters: [
    {
      title: 'Give Jules the cart check',
      detail:
        'River, a Procedures supervisor, opens **Engineering** → **Procedures** → **Track tasks**. Check **All dates** for an existing assignment first. Choose **Assign task**, find **PK-07** and select the approved **Check the packing cart** revision 2. Choose Jules, verify Pack 2 and add a short reminder for cart C-07. The employee list shows who has access. Check separately that the person knows the work.',
      cues: [
        'How can a check be completed, missed and failed? Open Procedures with River, the supervisor at our practice packing station.',
        'Choose Track tasks. Each morning Jules needs to check the same cart before packing starts.',
        'Check All dates for work already scheduled. Here the team has no dates yet.',
        'River chooses Assign task. If this button is missing, ask your Procedures supervisor to set up the check.',
        'Find PK-07, the number on the approved packing instruction. A similar title could belong to another cart.',
        'Choose Check the packing cart. Match PK-07 and revision 2 before assigning it.',
        'Select Jules, the employee who will do this check. Confirm that Jules knows the approved method.',
        'Check the station filled in from the procedure. This cart belongs at Pack 2.',
        'Write a short reminder for the printed card. Name the cart, the four blue trays and when to check.',
      ],
    },
    {
      title: 'Schedule three mornings across a weekend',
      detail:
        'Try **Daily** from Friday, January 8 through Tuesday, January 12, 2027. The preview counts five dates. Our example station closes on weekends. Change **Repeat** to **Monday to Friday** and check for January 8, 11 and 12. Set **09:00**, check **Central · Chicago** and choose a 15-minute board reminder. Leave **Job** blank for a station audit. Choose **Assign task** once and verify the audit number.',
      cues: [
        'Try Daily. We can check the dates and fix mistakes before anyone gets an assignment.',
        'Start on Friday, January 8. Our practice clock is at 8:45 that morning in Chicago.',
        'Repeat through Tuesday, January 12. Tuesday counts too. How many checks would that create?',
        'Five checks. Daily includes Saturday and Sunday, when this station is closed.',
        'Change Repeat to Monday to Friday. Use the schedule that fits your station.',
        'Read the preview again. Friday the 8th, Monday the 11th and Tuesday the 12th make three checks.',
        'Set the deadline to 09:00. That is nine in the morning on each of those dates.',
        'Check Central, Chicago. The station’s time zone decides when the work is due.',
        'Choose 15 minutes before. Due soon will appear on this board at 8:45.',
        'Leave Job blank. This check belongs to a station and applies even when the packing job changes.',
        'Review the person, dates and deadline, then choose Assign task once.',
        'Wait for Task assigned. If you lose the reply, look for the dates on the board before trying again.',
        'Find the number starting with AUDIT. Companion gave the station check its own reference.',
      ],
    },
    {
      title: 'Print one red and green card',
      detail:
        'Choose **Print Kamishibai card**. This is a two-sided reminder. Compare **Every check in this series** with **Only 2027-01-08**. A date at the end of the code opens just that date. Switch back to the series and choose **6 × 4 inches** for this holder. Check both faces before **Print or save PDF**. Use Letter paper at 100%, color, both sides and flip on the long edge. Cut around the border and face **TO DO** out. This recording uses a practice print destination.',
      cues: [
        'Only Jules can start and submit this check. River can prepare the paper for the station.',
        'Choose Print Kamishibai card. That means a card you turn over to show whether the check passed.',
        'Card for starts on Every check in this series. One reusable card can cover all three mornings.',
        'Read the red TO DO side. Match Pack 2, the usual worker, the dates and the reminder for C-07.',
        'Look below the square code. The series ID ends with the task number. It opens a list of dates.',
        'Read the green DONE side too. Show it only after a saved pass and reset to red before the next check.',
        'Try Only January 8. Use a dated card if it should open just one check.',
        'See the date added to the code? A Friday card would still open Friday on Monday.',
        'Choose Every check in this series again. We want one card that stays at Pack 2.',
        'Choose the six by four inch cut size to fit our holder. Check that both faces fit.',
        'Use Letter at 100 percent, in color. Print both sides and flip on the long edge.',
        'Choose Print or save PDF. This example checks the two pages without sending paper to a printer.',
        'Cut along the border and put TO DO facing out. Printing both sides has recorded no result.',
      ],
    },
    {
      title: 'Use the code to find Friday',
      detail:
        'Jules signs in with a separate employee account. Open **Procedures** → **Track tasks**. Scan the card or type the code below the square into **Scan a task card or type its ID**. Choose **Find task**, match the number, and look for the date and employee. A series shows all matching dates. **Today** narrows them to Friday. **Due soon** gives Jules a reminder. Finding the task leaves it unstarted.',
      cues: [
        'Now Jules opens Procedures with an employee sign-in. We will use the code from the red face.',
        'Choose Track tasks. Jules can see assigned work without the supervisor’s Assign task button.',
        'Find Due soon on the Pack 2 row. We are inside the 15-minute reminder window.',
        'Scan here or type the text below the square. We enter the printed code so you can follow without a scanner.',
        'Choose Find task. A scan looks up the card and leaves the check untouched.',
        'Match the task number. If the wrong card comes up, choose Show all tasks and check the printed ID.',
        'All dates shows three. This is how you can tell that the reusable card found the whole series.',
        'Choose Today. The other two dates belong to next week.',
        'Match Friday the 8th, Jules and Pack 2. The cart has yet to arrive, so the card stays red.',
      ],
    },
    {
      title: 'Spot a missed deadline before starting',
      detail:
        'The practice clock moves to **9:07 a.m.** when the cart arrives. Choose **Refresh**, then **Missed**. The 9:00 deadline has passed without a saved pass. **Failed** still shows zero because no check has failed yet. Open Friday’s row. Verify the date, worker, procedure and revision before **Start check**. If the assignment is wrong, stop and ask a supervisor. Keep Friday’s result on Friday’s record.',
      cues: [
        'The cart arrives at 9:07. Seven minutes have passed since the deadline. Choose Refresh for the latest board.',
        'Choose Missed to find the late check. We still owe a result for Friday.',
        'Failed shows zero. Missing a deadline tells us about the time. Nobody has checked the cart yet.',
        'Choose Open check for the 9:00 row. There is no need to create a second assignment.',
        'Check Jules and Pack 2 against the live assignment. A supervisor can hand one date to a different employee.',
        'Match PK-07 revision 2 with the card. Ask your supervisor before starting if the copies disagree.',
        'Choose Start check when you are at the cart. This records the start and opens the required steps.',
        'In progress still shows a missed deadline. Starting the check has supplied no answers.',
      ],
    },
    {
      title: 'Record the empty tray slot',
      detail:
        'Jules checks the cart tag and station sign and chooses **Pass** for step 1. Choose **Next step**. Count only the blue trays on C-07. The rule calls for four and there are three. Enter **3**, explain that slot 4 is empty and stop using the cart. Verify the date and revision before signing your own work. Choose **Record failure and hold**. Look for **Failed · On hold**, leave the card red and contact the supervisor.',
      cues: [
        'Read step 1 at the station. The tag says C-07 and the sign says Pack 2.',
        'Choose Pass for that match. We have only checked the identity of the cart.',
        'One required result remains. You cannot sign while an answer is missing.',
        'Choose Next step. Now we need to count the blue trays on this cart.',
        'Read the expected result. Slots 1 through 4 each need a tray. A spare on the bench would not count.',
        'Jules sees trays in slots 1, 2 and 3. Enter the actual count of three.',
        'Stop using the cart. Keep the red side out. The form now asks for an explanation.',
        'Name the cart, the count and the empty slot. River needs to know exactly where to look.',
        'Read January 8 and revision 2 before signing. Jules confirms doing the check even though the cart failed.',
        'Choose Record failure and hold. Keep the original count so the next person can see what happened.',
        'Look for Failed and On hold alongside Missed deadline. Now Friday has both a late check and a failed result.',
        'Contact River. Jules cannot lift the hold. Tell River the station, the date and which slot was empty.',
      ],
    },
    {
      title: 'Verify the fix as supervisor',
      detail:
        'River returns under the supervisor sign-in. In **Track tasks** choose **Failed**, then **Review hold** for January 8. Read both answers and Jules’s note. After checking that a replacement blue tray is in slot 4 of C-07, record what was verified. Choose **Resolve hold for recheck**. Check for **Resolution saved**. The card stays red until Jules performs and saves a new passing check.',
      cues: [
        'River signs in as supervisor and opens Procedures to follow up on Jules’s call.',
        'Open Track tasks. Use the team list to find the work assigned to Jules.',
        'Choose Failed. An earlier failure can stay here even after the employee fixes the problem.',
        'Match Friday, Jules and Pack 2, then choose Review hold.',
        'Read the failed step. The cart tag passed, but the count was three trays.',
        'Read Jules’s note. Slot 4 is the place to inspect on cart C-07.',
        'A replacement is now in place. River checks the cart and writes exactly what was verified.',
        'Choose Resolve hold for recheck. This keeps the failed reading and lets Jules try again.',
        'Check for Resolution saved. River has recorded the fix. Who still needs to count the trays?',
        'Keep the card red. Only Jules can supply the fresh result for this assignment.',
      ],
    },
    {
      title: 'Count again before showing green',
      detail:
        'Jules reopens **Track tasks**. Look for **Check again** and open Friday’s task. Read River’s note and choose **Start recheck**. Use **All steps** to see both blank answers. Confirm the tag and station again, then count all four trays. Enter **4**, sign and choose **Save completed check**. Wait for **Completed late** and the saved pass message. Turn the card green for Friday only.',
      cues: [
        'Jules returns to Procedures under the employee sign-in. On an open task, Refresh also brings in the fix.',
        'Choose Track tasks. Look for the same date with Check again beside it.',
        'Open Friday’s check. The late flag remains because nine o’clock has passed.',
        'Read River’s note about slot 4. We still need to verify the whole cart ourselves.',
        'Choose Start recheck to begin a new attempt on January 8.',
        'Choose All steps so both answers are in view. Check that the fields start empty.',
        'Match C-07 to Pack 2 again. Choose Pass based on what you see now.',
        'Count from the first slot through the fourth. All four contain blue trays. Enter 4.',
        'Check the date and revision and sign for this fresh count.',
        'Choose Save completed check. Wait for the saved result before touching the card.',
        'Completed late means the check passed after nine. The original deadline stayed in place.',
        'Now turn the card to green for Friday. Before the next check, put the red side out again.',
      ],
    },
    {
      title: 'Explain why one date appears three times',
      detail:
        'River reopens **Track tasks**. Compare **Missed**, **Failed** and **Completed**. All three filters include the same Friday. Choose **View evidence** to find Jules’s pass with four trays, the earlier count of three and River’s correction. Choose **Back** → **Planned** and verify two dates remain. Monday and Tuesday each need a new check.',
      cues: [
        'River opens Procedures again. Can the next shift tell what happened without asking Jules?',
        'Choose Track tasks. To do is empty. We will check the history before leaving.',
        'Choose Missed. Friday appears because the pass came after its deadline.',
        'Choose Failed. Find the same Friday marked Previously failed. That describes the first count.',
        'Choose Completed. One finished date appears. These three counts describe one check.',
        'Open View evidence for January 8 to see the two attempts together.',
        'Find the latest pass by Jules. The new count is four trays.',
        'Read the earlier failed count of three. River’s resolution explains why Jules checked again.',
        'Go Back to answer one last question. How much work did Friday’s pass finish?',
        'Choose Planned. Two mornings still need their own results.',
        'Monday the 11th and Tuesday the 12th are still assigned to Jules. Start Monday with TO DO facing out.',
      ],
    },
  ],
  practice:
    'Pause after River verifies the replacement tray. Which side of the card should face out? If Jules saves a count of four at 9:20, which lists will include Friday and how many dates will still need a check?',
  check:
    'Leave TO DO facing out until Jules repeats both steps and saves a pass. Friday then shows Completed late. Missed keeps the late date, Failed keeps the count of three and Completed includes the pass. Two dates stay planned. Turn the card back to red before Monday’s check.',
  outcome:
    'The reusable card opens the three Pack 2 dates. Friday’s history shows the missing tray, River’s fix and Jules’s passing count. Monday and Tuesday remain planned.',
  warning:
    'These dates, people and tray counts are for practice. Follow your own approved procedure. Sign only for work you did. A printed card or scan cannot record a pass.',
  tip: 'When a check looks missing, check the task number and date. Show all tasks clears a card lookup. Reset clears the board filters.',
  related: ['overview-procedures', 'use-procedures', 'course-procedure-training'],
});
