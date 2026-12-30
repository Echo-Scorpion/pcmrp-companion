import { prepareCourse } from './course';

export const planningCourse = prepareCourse({
  id: 'course-planning',
  page: 'planning',
  title: 'Plan a Friday build when a bench closes',
  summary:
    'Follow ten mounting plates from Sales Orders to a firm pilot schedule. Try an earlier delivery, then find a way to finish with the original parts.',
  terms:
    'full course worked example scheduling adopt plan compare scenarios reserve work center days CS-000015 FAB-002',
  needs: ['sales', 'supervise:sales', 'supervise:planning', 'purchasing'],
  chapters: [
    {
      title: 'Find the ten plates due Friday',
      detail:
        'In **Sales Orders** open **Companion orders** and select **CS-000015**. The customer can call for 50 mounting plates over time. Only 10 are due for this release. Find **FAB-002** and its required date of January 8. In **Planning**, check the source and search for the order number.',
      cues: [
        'Can we finish ten mounting plates by Friday? Start in Sales Orders with a practice order.',
        'Choose Companion orders. We need the release the sales team confirmed here.',
        'Open CS-000015. Match the order number before looking at the parts.',
        'Find FAB-002. The blanket covers 50 plates, but 40 have no release yet. Leave those out.',
        'Ten go to planning. Use January 8, the day the shop needs them, even though delivery is later.',
        'Go to Production and choose Planning. We will compare options without changing the sale.',
        'Check the planning day. It is Monday, January 4. Friday is four days away.',
        'Read the last successful source check. If it is overdue, refresh before relying on these dates.',
        'Enter CS-000015. A part number alone could find a different order or a shelf target.',
        'Choose Find. Both lines belong to this order, so check the part too.',
        'Choose FAB-002, ten each. The other line is for four brackets.',
      ],
    },
    {
      title: 'Work out what the shop must make',
      detail:
        'Leave the test dates blank and choose **Run comparison**. Of 12 plates on hand, 5 must stay on the shelf. That leaves 7 for this order. Make 3 more. Choose **Waiting on** to see the six inserts assigned to those plates. All six are on purchase order 812.',
      cues: [
        'Leave both dates blank for the first run. This keeps the original deadline.',
        'Run comparison. First answer how many to make. Then check when they can be ready.',
        'Twelve plates are on hand. Using all twelve would leave too few for the shelf.',
        'Safety stock is five. Subtract five from twelve. Seven can cover this release.',
        'Ten needed minus seven applied leaves three to make. Check Short here.',
        'The three plates take two working days. This time comes from a part override.',
        'Latest start is Thursday, January 7. Count Thursday and Friday as the two workdays.',
        'Finite finish is unknown. We have not yet told Planning which bench can do the work.',
        'Follow Waiting on to INSERT. These are the pieces that must arrive before assembly starts.',
        'Each new plate takes two inserts. Three plates need six. The open supply covers all six.',
        'PO 812, line 1, has six due Thursday. All six are assigned here. Buying six more would double up.',
      ],
    },
    {
      title: 'Put the closure on the calendar',
      detail:
        'Open **Work centers**. Enter **Bench A**, team **Assembly**, one job per day and Monday through Friday. Add January 7 as a closure. Assign the unassigned work, add the center and rerun. The bench now needs Friday and Monday. That misses the deadline by three calendar days.',
      cues: [
        'Open Work centers. Bench A is out for maintenance on the very day the inserts arrive.',
        'Enter Bench A. Use the same name as other plans so their bookings count.',
        'Enter Assembly as the team responsible for this bench.',
        'Keep one job per day. That means one job can use this bench at a time, even for several plates.',
        'Check the usual working days. Saturday and Sunday are off.',
        'Set Closed on to Thursday, January 7. A single repair day does not change every Thursday.',
        'Choose Add closure. Typing the date alone would leave it off the calendar.',
        'Keep Assign all unassigned jobs checked. Only the plate job needs a bench here.',
        'Choose Add work center to put that calendar into this scenario.',
        'Edits pending means the dates still describe the last run. Never promise a date from this view.',
        'Run comparison again. This time Planning must find two open days on Bench A.',
        'The bench can start Friday, January 8. The second workday is Monday, January 11. Three days late.',
        'Check Thursday in Daily capacity. Closed explains why the inserts cannot go straight to this bench.',
        'On Friday one of one slots is taken. This is the first day of our selected job.',
        'Choose Next week to find the second day. The weekend does not count as work time.',
        'Monday uses one slot too. We need a different plan to finish by Friday.',
      ],
    },
    {
      title: 'Test an earlier delivery',
      detail:
        'Follow **Waiting on** to the insert line. With Purchasing access, open **Test receipt** and stage all six for January 6. Rerun and inspect **Changes**. The earlier date would work, but the supplier has made no new promise. Look under **Review & history** for the reason this version cannot be firm.',
      cues: [
        'Go back to the inserts. Can the same six pieces help if they arrive a day earlier?',
        'The closure moves the need back to Wednesday. Thursday now covers the quantity a day late.',
        'Open Test receipt. This lets a buyer try a date without changing the purchase order.',
        'Check the proposed quantity. We need all six inserts to complete the three plates.',
        'Use January 6, the Wednesday shown here. Leave any unused balance on its original date.',
        'Choose Stage receipt. Nobody has asked the supplier to change the delivery.',
        'Run comparison with the earlier receipt. Look for a finish on or before Friday.',
        'Friday works if the inserts arrive Wednesday. The bench can work Wednesday and Friday.',
        'Choose Changes to check the effect on the rest of the plan.',
        'Read the INSERT row. Six go to this order on January 6. Its shortage stays at zero.',
        'Open Review & history. An on-time finish by itself does not make this option ready.',
        'Before firming says to remove proposed changes. The Wednesday delivery is still a guess.',
      ],
    },
    {
      title: 'Try a second bench with the original receipt',
      detail:
        'In **Changes** remove the receipt proposal. In this example Assembly has confirmed **Bench B** is available. Add it with the same weekday hours and no closure. Assign FAB-002 to B and rerun. Check the January 7 and 8 slots and the original arrival before saving.',
      cues: [
        'Return to Changes. The buyer can count on Thursday only.',
        'Remove the proposal. Keep the real maintenance day on Bench A.',
        'Open Work centers again. Assembly has a second bench that can do this job.',
        'Choose New work center. Only add a bench after the team confirms its calendar.',
        'Name it Bench B. This is a separate bench, so it gets its own capacity.',
        'Enter Assembly. Bench B handles one job per day and is open on Thursday.',
        'Add the center. The plate job already has an assignment, so it stays on A for now.',
        'In Jobs and load, switch FAB-002 to Bench B. Check the part before changing its assignment.',
        'Run comparison. We are using the original receipt and the second bench together.',
        'Finite finish is Friday, January 8, right on time. Now check the two dates behind that result.',
        'Thursday uses one slot on Bench B. Check that no earlier firm job already took it.',
        'Friday uses the other day. These selected slots are still a proposal.',
        'Follow Waiting on once more to verify the supply date before saving.',
        'The six inserts are back on January 7. We can meet the deadline without an earlier shipment.',
      ],
    },
    {
      title: 'Save, review and reserve the two days',
      detail:
        'In **Review & history**, name the scenario and explain the bench change. **Save draft** keeps revision 1. A Planning supervisor can mark it reviewed with a reason. A supervisor for both Planning and Sales can then confirm **Firm pilot schedule** for this release. Reopen the saved entry and check the decision history.',
      cues: [
        'Open Review & history. Check the source and any remaining reasons that prevent the booking.',
        'Name this scenario after the order and chosen bench so a coworker can find it.',
        'Explain why you chose B. Give the next reader the closure date and the delivery you kept.',
        'Choose Save draft. Saving keeps the evidence. It does not reserve either day.',
        'Revision 1 is a draft. If the inputs change, rerun and save a new revision before review.',
        'A Planning supervisor checks the release, calendar and materials. Record what was checked.',
        'Choose Mark reviewed. This records the review separately from the booking.',
        'Revision 2 says Reviewed. The two days are still free until a supervisor confirms the booking.',
        'This release also needs a Sales supervisor. Record the part, the bench and both days.',
        'Choose Firm pilot schedule. Read the confirmation before taking the last step.',
        'This reserves work center days in the pilot. It will not issue a job, send a PO or change a customer date.',
        'Confirm once. If you lose the reply, look up this scenario before trying again.',
        'Revision 3 is Firm. Keep the planning reference in case the team later needs to withdraw it.',
        'Choose Saved scenarios. Find the order by the name you gave it.',
        'Reopen the firm entry. Match the revision as well as the name.',
        'Read the booking reason in Decision history. Check Bench B and January 7 and 8.',
        'Practice question. If the supplier still says Thursday, which choice meets Friday without a new promise?',
        'Open the two slots under Jobs and load to see the dates on the saved plan.',
        'Bench B uses Thursday and Friday. Bench A would have finished Monday. The saved plan meets the deadline.',
      ],
    },
  ],
  practice:
    'Pause before the second comparison. With six inserts due Thursday and Bench A closed that day, mark two working days on a calendar. Then try Bench B in a practice scenario. Stop before confirming a booking.',
  check:
    'Bench A needs Friday and Monday. Bench B uses Thursday and Friday with the same six inserts. Check that the receipt still says January 7 and the finite finish says January 8.',
  outcome:
    'The saved firm revision reserves Bench B for January 7 and 8. The sale and the purchase order keep their original dates.',
  warning:
    'A firm pilot schedule reserves capacity only. A proposed purchase also needs purchase approval. If the source is old or a role is missing, stop and ask the responsible supervisor.',
  related: ['use-planning', 'receipt-planning', 'save-planning', 'blanket-sales'],
});
