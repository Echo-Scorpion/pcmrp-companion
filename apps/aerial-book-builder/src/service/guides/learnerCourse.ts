import { prepareCourse } from './course';

export const learnerCourse = prepareCourse({
  id: 'course-learner',
  page: 'skills',
  title: 'Complete your training and check your result',
  summary:
    'Follow Ari from a printed slip to a finished course. Set up a tray, retry a missed quiz after coaching and check when to renew.',
  terms:
    'my training my course learner employee personal training slip scan code TR start course continue course self-check quiz answers trainer check needs coaching attempts signature sign submit past courses targets renewals',
  chapters: [
    {
      title: 'Find your assignment',
      detail:
        'Sign in with your own account and open **Production → Skills**. In **My training**, look for **Prepare a practice kit**. Ari is on the Kitting day shift. The April 5 session is time set aside to practice. April 9 is the deadline. Check the two targets. A dash means a level has yet to be recorded. If you see a different name on the paper slip, give it back to the trainer.',
      cues: [
        'Ari Chen is signed in for the day shift. Open Skills under Production to find your own assignments.',
        'My training shows your courses and targets. Keep your slip with you and work under your own sign-in.',
        'Find Prepare a practice kit. If the name or station differs from your slip, check with your trainer.',
        'The session is April 5. That is when Ari and the trainer plan to work together.',
        'The due date is April 9. Set aside enough time for a demonstration before that date.',
        'Zero of two items are complete. Each item has its own result, even though there is just one slip.',
        'Look under My targets and renewals. The dash means there is no recorded level for preparing the tray yet.',
        'Matching labels has a higher target. Ari needs to show the trainer how to do it without help.',
        'Start course opens this assignment directly. This time we will use the printed code so you can see both ways in.',
      ],
    },
    {
      title: 'Fix a short slip code',
      detail:
        'Read the code printed below the square on the slip. In **Scan or type a training code**, type the **TR/** prefix and all 12 characters. Keep the leading zeros. You can also choose **Scan code**, check the value and choose **Use code**. Choose **Open slip**. If you missed a character, compare the groups against the slip. Check the course title, revision and station before starting.',
      cues: [
        'Scan code can read a picture of the square. Review the value before choosing Use code.',
        'Try typing the printed line. Ari has left off the last character. Can you spot where the code ends?',
        'Choose Open slip. A short code should keep you here so you can correct it.',
        'Read the message. Count the 12 characters after the slash, including both zeros at the beginning.',
        'The last group is C303. Ari checks the whole code against the slip and puts the missing 3 back.',
        'Open the corrected slip. This finds the saved assignment without signing anything.',
        'Check KIT-8, revision 1, Kitting and Day. The 15 minutes is an estimate for both items together.',
        'The two sections are Set up and Check the labels. Start with the tray so there is room to compare both bags.',
      ],
    },
    {
      title: 'Sign the tray self-check',
      detail:
        'Open **Prepare the tray**. Put the practice card in an empty tray. Leave both bags beside it, labels up. Add a note describing what you did. Type your own name under **Your signature**. Read the statement and check it only when it is true. Choose **Complete self-check** once. Check the saved count before moving to the next item.',
      cues: [
        'Prepare the tray is selected. Its target is level 1, so Ari is learning the setup first.',
        'Put the card in the empty tray. Leave the bags outside with both labels facing up.',
        'Use the optional note to describe exactly what you did. This gives the trainer something concrete to check.',
        'Use your own name to sign. Ari types Ari Chen because this is Ari’s practice assignment.',
        'Read the small print. This self-check will record level 1 for preparing the tray.',
        'Confirm only after doing the work yourself. If you change an answer or note, read the statement again.',
        'Choose Complete self-check once. Wait for the result before doing anything else.',
        'The message confirms that preparing the tray is complete. The second item still needs work.',
        'One of two items is complete. Check the selected item before you answer the quiz.',
      ],
    },
    {
      title: 'Try the two questions',
      detail:
        'Read **Match kit labels**. The card reads **0412**. There are two bags, **0421** and **0412**. Which one belongs in the tray? What should happen to the other one? In this example Ari checks only the first two digits and makes a mistake. Answer every question before submitting. A check by a trainer is required even if you get both answers right.',
      cues: [
        'For Match kit labels, the goal is level 3. A trainer needs to see Ari do this independently.',
        'Read the whole instruction before answering. Pick one bag and decide what to do with the other.',
        'Ari has one try. Other courses may allow more attempts. Check this line each time you open a quiz.',
        'The card says 0412. Look closely at the last two digits of each choice.',
        'Ari sees 04 and picks the first bag, 0421. Watch what happens when two digits get swapped.',
        'Read the second question separately. There is still another bag at the table.',
        'Leave it outside the tray and tell the trainer. That keeps a second bag out of the kit.',
        'Ari asks for help with the last two digits. A question here stays with this attempt.',
        'This is a separate item. Sign again after checking your own answers.',
        'The trainer must still check the work. Submitting the quiz alone cannot record level 3.',
        'Read the confirmation and check it when you are ready to send these answers.',
        'Choose Submit quiz. Wait for a saved result before trying to leave or start over.',
      ],
    },
    {
      title: 'Ask for coaching after a miss',
      detail:
        'Ari got one of the two questions right. **Needs coaching** means the trainer needs to go over the task with you before allowing another attempt. Check **Course history** for the saved result. Choose **Back** to check your two targets separately. If the trainer has already allowed another attempt, refresh the list. Reopening the slip alone cannot add an attempt.',
      cues: [
        'One of two questions was right. This score belongs to the quiz. The tray self-check still counts.',
        'There are no attempts left. Ask a trainer to work through the labels with you.',
        'Needs coaching marks the item to practice. Leave the completed tray item alone.',
        'In Course history, find the saved quiz attempt. This practice course shows missed attempts to the learner.',
        'Ari’s question about the swapped digits is still here. Show it to the trainer when you practice.',
        'Choose Back to check what carried over to My training.',
        'The first target now reads 1 out of 1. The missed quiz did not undo the tray check.',
        'The second target is still blank. Practicing with the trainer comes before the next attempt.',
        'View result lets you read the saved score. You cannot submit another answer until the trainer allows a retry.',
        'Ari and the trainer read 0412 beside 0421. The trainer then allows one more try from a separate account.',
      ],
    },
    {
      title: 'Read the note and try again',
      detail:
        'After coaching, the trainer records permission for another try from their own account. Choose **Refresh** or return to **My training** and choose **Continue course**. Read the trainer note. Point to the digits in order, including the first zero. Match the card to **0412**. Keep the other bag outside and tell the trainer. Sign and submit this new attempt.',
      cues: [
        'Stay signed in as yourself. Choose Refresh to see whether the trainer’s decision has arrived.',
        'Read the trainer note. Point at each digit in order and say the last two aloud before picking.',
        'Last score still shows one of two. The earlier attempt stays in history after coaching.',
        'Check the remaining count. Ari has exactly one new try.',
        'Go back to see how to resume from your own list if you no longer have the slip handy.',
        'Choose Continue course on the same assignment. The first item is still complete.',
        'Read the card from the beginning. Zero, four, one, two. Both bags start with zero and four.',
        'The bag ending in 12 matches. Choose Bag 0412 this time.',
        'Answer the second question again. Keep the spare bag outside the tray and tell your trainer.',
        'Leave a short note explaining which detail you changed after coaching.',
        'Check that the signature belongs to this new attempt. Sign as yourself.',
        'Confirm the corrected work only after checking both choices.',
        'Submit the new answers. The saved score will tell you whether the correction worked.',
      ],
    },
    {
      title: 'Show the trainer your work',
      detail:
        '**Score · 2 of 2** means both answers are correct. **Trainer check** means the skill is still waiting for a demonstration. Return to **My training**. Show the trainer how you choose a bag using a fresh card and how you handle the extra bag. The trainer can ask for more practice or record the level after watching you. They use their own account.',
      cues: [
        'Two of two answers are correct. That is the quiz score. Now look at the course count.',
        'Only one item is complete. The trainer still needs to see the second skill in person.',
        'The label beside Match kit labels now says Trainer check. There is no extra quiz to submit.',
        'Show a Skills supervisor how you choose the bag and handle the spare.',
        'Return to My training so you can recognize the same request in your list.',
        'One item is waiting. The trainer watches Ari match a fresh card and can ask for more practice if needed.',
        'The level is still blank. After seeing Ari work independently, the trainer signs off in a separate account.',
      ],
    },
    {
      title: 'Verify the level and reopen the record',
      detail:
        'After the trainer signs, refresh **My training**. Both items should now count. Check the new level and the May 5 expiry in **My targets and renewals**. Choose **View record** under **Past courses**. Compare the first score, the trainer note, the second score and the final decision in **Course history**. Choose **Check my targets** to return. Plan a renewal with your trainer before the expiry date. If it expires today, ask for the renewal today.',
      cues: [
        'Choose Refresh after the trainer confirms the sign-off. Keep this same assignment and sign-in.',
        'Check the count again. Two of two items are complete and the course has moved to Past courses.',
        'Match kit labels now reads 3 out of 3. Ari has reached the target for independent work.',
        'The trainer checked Ari on April 5. This example needs renewal after 30 days, on May 5.',
        'Ask the trainer when to renew. Finishing today leaves that May deadline in place.',
        'Find the finished practice kit under Past courses. View record reopens the same saved assignment.',
        'Check the slip code and revision again. You should see KIT-8 and the same code ending in C303.',
        'Both items are complete. Select Match kit labels to inspect the result that needed a trainer.',
        'Confirm the completion and expiry dates. A later course can have different renewal rules.',
        'Course history lists the latest decision first. Here the trainer describes what Ari demonstrated.',
        'Find the second quiz score. It shows both answers were correct before the trainer approved the level.',
        'Below that, the coaching note explains what to practice between attempts.',
        'The original one of two is still in the record. A retry adds evidence without replacing the first result.',
        'Choose Check my targets to return to your personal list.',
        'No courses are waiting. Remember to arrange the next check before the expiry shown below.',
      ],
    },
  ],
  practice:
    'Pause after the second quiz. The score says 2 of 2 and the course says 1 of 2 items complete. Which item counted? What should Ari do next? Where will the finished record appear?',
  check:
    'The tray self-check counted. Ari still needs to show the trainer how to match the bag and handle the extra one. After the trainer signs off, refresh My training and choose View record under Past courses.',
  outcome:
    'Ari can see both attempts, the coaching note, a level of 3 for matching labels and the May 5 renewal date.',
  warning:
    'The names, codes and dates in this example are fictional. Sign only for your own work. In your assignment, follow the instructions and deadlines your trainer provided.',
  tip: 'Missing a slip? Look for Start course or Continue course in My training. If the assignment is missing, ask your trainer to check which sign-in is linked to you.',
  related: ['learn-help'],
});
