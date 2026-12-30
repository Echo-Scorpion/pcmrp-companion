export const pickLessons = [
  {
    id: 'overview-picking',
    kind: 'overview',
    page: 'picking',
    title: 'Pick Lists overview',
    summary:
      'Find the bin, divide available stock between jobs and spot a shortage before you walk the floor.',
    terms:
      'pick lists tour introduction beginner overview production kit route order shortage area bin Stores Paint',
    steps: [
      [
        'Choose your starting point',
        'Open **Pick Lists** under Production. Use **Released jobs** to record work in Companion. Choose **Work Orders** for paper instructions when you have a printed order.',
      ],
      [
        'Check the demand',
        'Match the job, assembly, revision and quantity. Select up to 20 jobs for one trip. Earlier required dates get the first share of stock.',
      ],
      [
        'Build the route',
        'Choose **Build pick sheet**. Check the source and journal number at the top. Read down the sheet by area, then bin. The bin is the part location shared by both areas.',
      ],
      [
        'Follow Take',
        'Look for the job and line at each stop. **Free** is the area balance. **Take** is the amount for this job here. **Short** shows what is still missing after sharing stock. Split lines repeat the order totals.',
      ],
      [
        'Find your stop',
        'Scan a part or type a bin in **Find a line**. Use **Area** for a single trip through Stores or Paint. **Clear filters** brings back the full sheet.',
      ],
      [
        'Check the printed scope',
        '**Print pick sheet** uses the visible rows in their current order. Printing leaves the journal unchanged. Record each physical movement separately on a released job.',
      ],
    ],
    outcome:
      'For five clips with three available, take three and flag two as short. The next worker can find the same job and line.',
    warning:
      'This rehearsal keeps its own stock and work in progress. It leaves pc/MRP and the live plan unchanged.',
    related: ['use-picking', 'paper-picking'],
  },
  {
    id: 'use-picking',
    page: 'picking',
    title: 'Gather, stage and issue material to WIP',
    summary:
      'Use a ticket and lot to follow three of five clips from Stores into work in progress. Leave the shortage visible for the next shift.',
    terms:
      'scan barcode duplicate ticket lot serial partial stage held issue return put back damaged scrap supervisor correction reverse journal charge cost final receipt output',
    steps: [
      [
        'Open a released job',
        'In **Pick Lists**, check the job and choose **Build pick sheet**. Select the part on the matching line. Compare the area, bin, unit and quantity with the items in front of you.',
      ],
      [
        'Gather only what you have',
        'For five clips with three available, enter **3** in Quantity (EA). Add the lot if known. For a serial, enter exactly one unit. Use a **Unique ticket** for this movement, then choose **Record gather**.',
      ],
      [
        'Check the hold',
        'Find the receipt number and the held count. Free stock has already fallen by three. If the reply was lost, choose **Retry same entry** or **Refresh sheet** and check the journal before entering more.',
      ],
      [
        'Stage at the job',
        'Under **Movement**, check the gather number and lot. Enter the quantity delivered to the job and choose **Record stage**. If you stage two of three, one remains held.',
      ],
      [
        'Issue the staged quantity',
        'Match the stage number and choose **Record issue to WIP**. For three staged and issued, look for **3 in WIP** and two still to gather. The journal keeps the job, line, movement number and worker.',
      ],
      [
        'Handle unused or damaged material',
        'Choose **Put back** for gathered or staged material. Choose **Return from WIP** against an open issue for unused pieces. A supervisor can record **Scrap**. Enter the amount and reason. Check the reopened requirement.',
      ],
      [
        'Check finished quantities',
        'Review the amount covered by issued components. **Partial receipt** needs a quantity below the remaining order and a destination area. A supervisor can enter estimated charges and use **Final receipt** when every remaining unit is covered.',
      ],
      [
        'Correct a mistake',
        'Ask a supervisor to check later use of the stock. Choose **Reverse** for the newest active movement on this job and enter a reason. Check the new journal entry before recording the replacement with a new ticket.',
      ],
    ],
    outcome:
      'Gathering removes free stock once. Staging and issuing move that balance forward. You can trace an open issue back to its original gather.',
    warning:
      'A repeated ticket is blocked. Check the movement journal before trying another number. Lot and serial labels come from the worker.',
    tip: 'If the sheet requires a source check, wait for a successful check and refresh. After an inventory change, reopen the sheet and review the new quantities.',
    related: ['overview-picking', 'paper-picking', 'return-picked-parts'],
  },
  {
    id: 'paper-picking',
    page: 'picking',
    title: 'Prepare a pick sheet from a printed Work Order',
    summary:
      'Build read-only instructions for a floor trip, even when Released jobs is unavailable.',
    terms:
      'paper print checklist current BOM assembly breakdown work order reference dispatch off area bins sign check',
    steps: [
      [
        'Start from the paperwork',
        'Open **Pick Lists** and choose **Work Orders**. Enter the Work Order reference exactly as printed so the picker can match it to the packet.',
      ],
      [
        'Check the assembly',
        'Enter the assembly number or use **Find an assembly in Inventory**. Enter the whole **Build quantity** from the order.',
      ],
      [
        'Add each order once',
        'Choose **Add Work Order** and review the reference, assembly and quantity. Repeat for other orders on the same trip. Remove a mistaken entry before adding its replacement.',
      ],
      [
        'Check the sheet',
        'Choose **Build pick sheet**. Compare the assembly revision and current direct components with the packet. Check earlier issues with the person who prepared the order.',
      ],
      [
        'Prepare the handoff',
        'Filter by area or bin and check the visible row count. Choose **Print pick sheet**. Mark the boxes as you go, then sign the sheet and add the time for the next worker.',
      ],
    ],
    outcome:
      'The floor gets an area and bin list with the Work Order reference on every line. Building or printing this sheet creates no release or stock entry.',
    warning:
      'Prior issues on a paper order are unknown. Stop and check any revision, quantity or inventory unit that differs from the packet.',
    related: ['overview-picking', 'use-picking', 'return-picked-parts'],
  },
  {
    id: 'return-picked-parts',
    page: 'picking',
    title: 'Return extra parts you picked for a job',
    summary:
      'Put back held or staged parts and return unused material from work in progress (WIP). Match each spare to its original movement.',
    terms:
      'I picked too many parts for the job overpicked overpick pulled too much excess leftover unused spare clips extra kit put back gathered held staged issued material WIP return to stock restock unissue wrong quantity bin lot serial',
    steps: [
      [
        'Check whether you recorded the pick',
        'Count the usable spares. Printing a pick sheet or checking a box on a Work Order makes no stock entry. Check the journal for earlier picks. If an extra piece was never recorded, return it under your shop procedure and correct the paper count. If the entry itself is wrong, ask for a correction first.',
      ],
      [
        'Match the original job and line',
        'Open **Pick Lists** and choose **Released jobs**. Select the original job, then **Build pick sheet**. Choose the part on the matching line. For job WO-0000000000001042, check CLIP-010 on line 010 in Stores, bin A-12, lot L-7. Match any serial number too.',
      ],
      [
        'Separate staged and issued quantities',
        'Your station needs just one clip now. The **Movement journal** shows three staged and two of those issued. One staged clip and one issued clip can go back. Match each to its own entry. For a long journal, use **Open material** and **Show older entries** to find the right movement.',
      ],
      [
        'Put back the staged spare',
        'In **Movement**, choose **Put back** against the gather for a held piece or the stage for a staged piece. Here **Put back #2** has 1 EA open. Return that clip to its bin. Check the quantity, enter **Unused staged clip** in **Reason** and choose **Record put back**. Check receipt #4.',
      ],
      [
        'Find the original issue',
        'For an unused issued part, find the row for the issue itself. Here entry #3 says **Issue to WIP #2** because it came from stage #2. Choose **Return from WIP #3** for lot L-7. The number on the return must match the issue.',
      ],
      [
        'Enter just the excess',
        '**Quantity (EA)** starts at the open amount of 2. Change it to **1** for the single unused clip. Return that clip to bin A-12 with lot L-7. Enter **Unused issued clip** in **Reason** and choose **Record return from WIP**. Check receipt #5.',
      ],
      [
        'Verify the balances',
        'Check **Put back #2** and **Return from WIP #3** in the journal. Each restores one clip to Stores. The sheet shows 0 staged, 1 in WIP and 2 free. The job still requires five clips, so four are left to pick and two remain short.',
      ],
      [
        'Correct a recording mistake',
        'If the recorded move never happened or you entered the wrong quantity, ask a supervisor to review the journal before posting anything else. **Reverse** applies to the newest active movement on that job. The supervisor checks later use, gives a reason and records the correct movement if needed.',
      ],
    ],
    outcome:
      'The original job keeps its movement history. Returning usable parts increases free stock in the original area and reopens demand in Companion. Live pc/MRP stock and the live plan stay unchanged.',
    warning:
      'Never exceed the open amount on the original entry. Use one whole unit per serial. Material already consumed, scrapped or returned is unavailable. Ask a supervisor about damaged parts, a fully received job or a missing reference.',
    tip: 'If a receipt is uncertain, check the journal with **Refresh sheet** or choose **Retry same entry**. Avoid entering a second return for the same piece.',
    related: ['use-picking', 'paper-picking'],
  },
] as const;

export const pickCaptions = {
  'overview-picking': [
    'Open Pick Lists in Production to plan a trip through Stores and Paint.',
    'Match WO-0000000000001042 to the assembly and quantity. Choose more jobs for a shared trip.',
    'Build the sheet to divide available material between the selected jobs.',
    'Find CLIP-010 in Stores, bin A-12. Take three clips for line 010.',
    'Five are required. The Short column shows the two you still need.',
    'Enter the bin in Find a line to narrow the trip to this stop.',
    'Print pick sheet uses these filtered rows. Printing leaves the journal unchanged.',
  ],
  'use-picking': [
    'Open Pick Lists before moving material for a released job.',
    'Select WO-0000000000001042. Check the assembly revision and the five units required.',
    'Build the sheet. Confirm the job, line, bin and inventory unit.',
    'Count three clips at the bin. Check EA and enter the count you found.',
    'Copy the lot from the package so the next worker can match it.',
    'Scan a unique ticket for this gather. Another scan of the same ticket will be blocked.',
    'Record gather to hold three clips. This reduces free stock once.',
    'Check receipt number 1 before delivering the material.',
    'Record stage against that gather after taking all three clips to the job.',
    'Record issue to WIP against the stage when the worker takes the material into production.',
    'Three clips are in work in progress. Two still need to be gathered.',
    'Check the journal. The issue links to stage 2, which links back to gather 1.',
  ],
  'paper-picking': [
    'Open Pick Lists with the printed Work Order in front of you.',
    'Choose Work Orders for paper instructions. This also works when Released jobs is unavailable.',
    'Copy the reference from the packet so the picker can match each line.',
    'Enter the assembly number shown on the order.',
    'Enter the number of assemblies to build. Here the order calls for five.',
    'Add the Work Order and review the reference, assembly and quantity.',
    'Build the sheet from the current direct components.',
    'Confirm any prior issues and check the revision against the paperwork.',
    'Use Print pick sheet for the floor copy. No release or movement is recorded.',
  ],
  'return-picked-parts': [
    'Picked too many parts for the job? Open Pick Lists. Printing a sheet alone makes no stock entry.',
    'Match the original job, WO-0000000000001042. Several jobs can use the same part.',
    'Build the sheet and find CLIP-010 on line 010 in Stores, bin A-12.',
    'One clip is staged and two are in WIP. You have one spare from each group.',
    'Choose Put back against stage 2 for lot L-7. A held piece would use its gather number.',
    'Check the open amount of 1 EA. Enter the reason for putting that clip back.',
    'Place the staged clip back in Stores and choose Record put back. This leaves WIP unchanged.',
    'Choose Return from WIP against issue 3. Check the issue number and lot before changing the quantity.',
    'Two are open on this issue. Change Quantity to 1 for the only unused issued clip.',
    'Give the reason. If the original entry was wrong, ask a supervisor to review it for reversal.',
    'Put the unused clip back in Stores, bin A-12, with lot L-7. Choose Record return from WIP.',
    'Two clips are free again and one stays in WIP. Four are left to pick and two are still short.',
  ],
} as const;
