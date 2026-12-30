import { prepareCourse } from './course';

export const bomExcelCourse = prepareCourse({
  id: 'course-bom-excel',
  page: 'bom-editor',
  needs: ['edit_bom_drafts'],
  title: 'Edit a BOM and export multiple levels to Excel',
  summary:
    'How many hub bolts go into four carts, including the spares? Try a second axle, track the same wheel in two places and save just the rows a reviewer needs.',
  terms:
    'full course worked example engineering bill of materials multilevel multi-level nested subassembly subassemblies exploded tree occurrences usage per parent extended totals choose rows columns paths FAB-101',
  chapters: [
    {
      title: 'Find the cart and its spare wheel',
      detail:
        'In **Engineering**, open **BOM Editor**. Find **FAB-101**, the practice cart, and check revision **A**. A bill of materials (BOM) lists what goes into one assembly. Expand **AXLE** and then the **WHEEL** inside it. Two wheels mount on each axle. Each wheel uses three hub bolts. Line 2 of the cart is a separate spare wheel.',
      cues: [
        'How many bolts go into four carts? Open BOM Editor in Engineering. We will work on a practice design.',
        'Type FAB-101 in Find a BOM. Start with the whole cart so the spare counts too.',
        'Match the number to Practice cart. A bill of materials, or BOM, lists what goes into one cart.',
        'Choose the part number to open the parts list.',
        'Check the starting version. We are working from revision A.',
        'Four direct components attach to the cart. Some have parts lists of their own.',
        'Line 2 is a wheel. The reference says Spare on rack. Keep that separate from the wheels on the ground.',
        'Open the arrow beside AXLE. An assembly inside a bigger one is called a subassembly.',
        'Look at the indented wheel. Each axle kit includes two wheels, one on each end.',
        'Expand that wheel. We want to see how the hub attaches.',
        'Three bolts go into one wheel. The spare uses this same wheel assembly.',
      ],
    },
    {
      title: 'Catch a quantity counted twice',
      detail:
        'The proposal adds a second axle kit to each cart. Four carts need eight kits altogether. In this practice example, see what happens if you enter **8** under **Qty per parent**. Open **Preview** beside **Export Excel** and enter **4** for **Build quantity**. The preview shows 32. Choose **Cancel** and change the axle line to **2**. Give the estimate a short **Save description**.',
      cues: [
        'The old cart has one axle. The proposed cart needs two. For four carts that makes eight kits.',
        'Here is an easy mistake. Watch what happens when we put the whole batch of eight on this line.',
        'Export Excel saves the open level directly. Even with those arrows open, it leaves out the parts inside.',
        'Select Preview beside Export Excel to check the numbers before saving.',
        'The preview includes the change we just typed. No one has saved a new BOM.',
        'Set Build quantity to 4. This is the number of finished carts.',
        'Extended says 32 axle kits. That is four carts times eight kits each. We only wanted eight in total.',
        'Choose Cancel. This closes the preview and keeps the editor open so we can fix the mistake.',
        'Read the column heading. Qty per parent asks how many kits go into one cart.',
        'Replace 8 with 2. Editing a line here requires permission to edit preliminary BOMs.',
        'Add a description so the reviewer can tell this estimate includes the spare.',
        'Unsaved changes means the proposal is still open. Production continues to use the original BOM.',
      ],
    },
    {
      title: 'Compare the first two levels',
      detail:
        'Open **Preview** again. Check **First level** with **Build quantity** set to **4**. The axle line now shows **8** under **Extended**. The four direct lines include a future decal. Select **Only include lines active on a date**, then set **Active on** to **January 8, 2027**. Three lines apply. Select **Through level** and leave **Last level** at **2**. The spare’s bolts appear, but the axle wheels still have another level inside.',
      cues: [
        'Open Preview again. We will check the correction first, then work down to the bolts.',
        'First level lists only the direct lines. It starts with every date, including expired and future lines.',
        'Enter 4 again. A new preview starts with one finished cart.',
        'Two kits per cart times four carts gives eight. This is the total we expected.',
        'The decal has a start date of February 1. Our carts are for January. Should it be on this list?',
        'Turn on Only include lines active on a date. This lets us check the list for the day of the build.',
        'Use January 8, 2027. A line counts on its first and last active day.',
        'Three rows remain. The decal is gone, and we still have the axle kit, spare and deck.',
        'Choose Through level to see what goes inside the direct parts.',
        'Last level is 2. Level 1 is attached to the cart. Level 2 goes inside those parts.',
        'Leave this box clear. Open branches keep their displayed versions. Unopened ones use the pc/MRP source here.',
        'Five rows now. The wheels on the axle have appeared, but the only bolt line belongs to the spare.',
        'Twelve bolts fit the four spares. Pause here. Which wheels still need bolts?',
      ],
    },
    {
      title: 'Follow both paths to the bolts',
      detail:
        'Choose **All levels**. In **Path**, the numbers are positions. **1.1.1** follows axle, wheel, bolt. Eight axle kits carry 16 wheels. Three bolts per wheel gives 48 bolts. **2.1** follows spare wheel, bolt. Four spares use 12 more. Check **Add totals by part and unit** and open **Preview part totals**. Two bolt occurrences add up to **60 EA**.',
      cues: [
        'Choose All levels. We need one more level for the bolts inside the mounted wheels.',
        'Now there are six rows. The indentation in Tree shows which pieces fit inside others.',
        'Eight axle kits carry two wheels each. Extended shows 16 mounted wheels for the build.',
        'Read Path from left to right. Position 1.1.1 goes from the cart to the axle, the wheel and finally the bolt.',
        'Sixteen wheels times three bolts each gives 48 bolts. Extended already includes all four carts.',
        'Position 2.1 goes straight through the spare wheel to its bolts. Same part number, different use.',
        'The four spares take 12 more bolts. Keep both rows or the count will come up short.',
        'Check Add totals by part and unit to include a separate sheet. EA means each.',
        'Open Preview part totals to see what the extra sheet will contain.',
        'The wheel occurs in two places. Sixteen mounted wheels and four spares make 20 wheels.',
        'Forty-eight plus twelve gives 60 bolts. This is usage before checking stock or open orders.',
      ],
    },
    {
      title: 'Pick the five rows that explain the count',
      detail:
        'The reviewer needs just the axle and wheel parts. Set **Rows** to **Pick rows** and **Show** to **One branch**. With **Path number** set to **1**, pick all three matches. Change the path to **2**. Pick the spare and its bolt. Choose **Preview picked rows (5)**. The axle branch stays selected and the deck stays out.',
      cues: [
        'Close the totals. Our reviewer needs only the axle kits, wheels and bolts, with a way to check the count.',
        'Set Rows to Pick rows. This lets us keep the axle branch while we look for the spare.',
        'Start with an empty selection. Save workbook stays off until at least one row is checked.',
        'Under Show, choose One branch. This follows one particular use of a part and everything inside it.',
        'Check Path number. Here 1 starts at the axle kit. Using 1.1 would start at its wheel and leave out the kit.',
        'Pick all three matches. We have the axle kit, its wheel and the bolts inside that wheel.',
        'Enter 2 in Path number. Only the spare branch is visible now. Our three earlier picks are still counted.',
        'Check the spare wheel. Its path starts with 2 because it sits on the second line of the cart.',
        'Pick the bolt under the spare as well. Checking a parent does not select its children for you.',
        'Preview all five picks together. The axle kit is still here even though the last filter hid it.',
        'Check the axle path. If a row is missing, use Change picks to put it back before saving.',
      ],
    },
    {
      title: 'Keep the fields that let someone check your work',
      detail:
        'Open **Choose columns** and **Clear columns**. Keep **Tree**, **Level**, **Part number**, **Usage per parent**, **Unit**, **Extended**, **Path** and **Reference**. Totals need the part number, unit and extended amount. If any rows need review, keep **Review** too and investigate those rows. Part totals skip them.',
      cues: [
        'Open Choose columns. The reviewer needs the quantities and enough clues to tell the two wheel rows apart.',
        'Clear columns to start with an empty list of fields. Your five row picks stay in place.',
        'Choose Tree for indentation. It helps someone reading down the list see where each assembly starts.',
        'Keep Level. The mounted bolts are on level 3 and the spare bolts are on level 2.',
        'Keep Part number. Use this column when filtering in Excel because it has no indentation.',
        'Usage per parent tells us how many bolts go into one wheel. Here that number is three.',
        'Extended gives the count for the whole build along each path.',
        'Read the message at the bottom. We asked for totals, but left out the unit.',
        'Add Unit. Numbers only make sense with a unit, and we need to know these are individual bolts.',
        'Choose Path to keep the route to each bolt, even if someone sorts the rows later.',
        'Choose Reference so the rack location stays with the spare wheel.',
        'Close the list. Eight columns are selected. If the preview flags a row, keep Review and investigate it.',
      ],
    },
    {
      title: 'Save and check the three sheets',
      detail:
        'Open **Preview part totals** again. Look for **8 AXLE**, **20 WHEEL** and **60 BOLT**. Expand **Assembly** to check the version, date, build quantity and scope. Choose **Save workbook** and save a new file. Open it in Excel and match the five **BOM tree** paths to the preview. Confirm **Assembly** says **Unsaved changes** and **Part totals** shows 60 bolts from two occurrences. The original cart still has one axle kit.',
      cues: [
        'Reopen the totals. They now cover only the five rows we picked. The deck is gone.',
        'Read the three totals together. Eight kits, twenty wheels, sixty bolts. Never add different parts together.',
        'Open Assembly. This sheet travels with the tree and explains where the numbers came from.',
        'Version says Unsaved changes. Label the file as an estimate so nobody takes it for an approved design.',
        'Check our note about the spare. The Assembly sheet can include comments too. Read them before sharing.',
        'Check January 8 here. Look for All levels and a build quantity of four on the same sheet.',
        'Five rows and three sheets. The row count covers just the five lines we selected on BOM tree.',
        'Choose Save workbook. In the desktop save window, use a new name such as Four carts estimate.',
        'Wait for Excel workbook saved. Open the file in Excel and match the paths, Assembly details and totals.',
        'The editor still says Unsaved changes. Save Preliminary is a separate step if you intend to keep the design.',
      ],
    },
    {
      title: 'Try two carts without saving another file',
      detail:
        'Try the same proposal for two carts. Reopen **Preview**, select **All levels**, use **January 8, 2027** again and enter **2** for **Build quantity**. Keep **All matches**, set **Look in** to **Part number** and search **BOLT**. Predict the new total, open **Preview part totals** to check it, then choose **Cancel**.',
      cues: [
        'Reopen Preview for two carts. How many bolts will they need with a spare on each? Pause and try it on paper.',
        'Set Build quantity to 2. Leave the two kits per cart alone.',
        'Pick All levels so the mounted wheels and the spare both contribute bolts.',
        'Use the same January 8 build date. We only want to change the number of carts.',
        'This time leave Rows on All matches. Look in Part number to find just the bolt lines.',
        'Type BOLT. The mounted wheels use 24 and the spares use 6.',
        'Open Preview part totals. You can check the answer without adding a sheet or saving a second file.',
        'Thirty bolts. A second check is five wheels per cart times two carts times three bolts each.',
        'Choose Cancel. The first workbook still covers four carts and the open proposal still uses two kits per cart.',
      ],
    },
  ],
  practice:
    'Pause at the four-cart result. Sketch the two paths to a bolt. If you make just two carts and still pack one spare on each, how many bolts belong on each path? Check in the preview and cancel without saving.',
  check:
    'Two carts use four axle kits. Their eight mounted wheels use 24 bolts. Two spare wheels use 6 more. The two BOLT rows total 30 EA, exactly half the four-cart estimate.',
  outcome:
    'The Excel estimate for four carts has five rows on BOM tree, the working version on Assembly and 60 bolts on Part totals. The edit stays open in Companion.',
  warning:
    'Practice on a training copy only. You need permission to edit preliminary BOMs. Exporting leaves the BOM unsaved. If the data or your access changes, close the preview and check the current BOM before choosing rows again.',
  tip: 'Choose the date and levels before picking rows. Changing the build can clear picks. Totals use selected occurrences, keep negative signs and omit rows flagged for review. Check stock and open orders separately before buying.',
  related: ['find-bom', 'edit-bom', 'bom-report', 'export-excel', 'review-bom'],
});
