import { prepareCourse } from './course';

export const linkedLibraryCourse = prepareCourse({
  id: 'course-linked-library',
  page: 'documents',
  title: 'Find a moved kit in SharePoint with Excel and PowerPoint',
  summary:
    'Find the tote for WO-15 before the 14:30 handover. Link a synced folder, read two worksheets, follow a shift update and check what changed.',
  terms:
    'full course beginner SharePoint Microsoft OneDrive sync File Explorer library shortcut original file desktop Office Excel workbook worksheet PowerPoint slide online only cloud preview refresh changed file stale remove link team handover WO-15 tote 0042',
  chapters: [
    {
      title: 'Decide where to look for the kit',
      detail:
        'Second shift needs a tote of brackets for **WO-15**, part **FAB-001**, serial **23**. A tote is the container carrying the parts. Open **Engineering → Documents**. Under **Controlled documents**, search **Library** for the part. The approved drawing tells you how the bracket looks. The shift team keeps the tote location in a working file. Choose **SharePoint** to find it. This lesson uses made-up files.',
      cues: [
        'Second shift needs a kit for WO-15 by 14:30. Open Documents under Engineering.',
        'Start in Controlled documents. Our part is FAB-001, a bracket. These records show which drawings were approved.',
        'Library shows the latest revision of each document. A revision is an identified version.',
        'Enter FAB-001 in Search records. We also have a job number and a serial number for this kit.',
        'Choose Search to see what the part number brings back.',
        'DW-15 is a drawing. Rev B means that we are looking at revision B.',
        'Approved describes this drawing. We still need to find the tote, the container holding the brackets.',
        'Choose SharePoint. The shift team keeps working files there, including a list of tote locations.',
        'Our goal is to find the right tote before the handover. Every file in this video is a training example.',
      ],
    },
    {
      title: 'Link the synced folder on this computer',
      detail:
        'Look in **File Explorer** for the folder under your work account. If it is missing, expand **My folder isn’t in File Explorer**. Follow the steps to sync the team library through OneDrive. Ask the owner if you need access. Choose **Link a folder** and select the synced folder on your computer. The lesson supplies **Assembly handovers** automatically. Check the company and folder name before continuing.',
      cues: [
        'A synced folder appears in File Explorer. OneDrive keeps it connected to the team library.',
        'If the folder is missing, expand this question. You can come back to these steps on your own computer.',
        'Start at the team library in SharePoint. If you cannot get in, ask its owner for access.',
        'Choose Sync, allow OneDrive to open and use your work account if Microsoft asks you to sign in.',
        'Wait until you can see the folder under your company in File Explorer. That is the folder you will select.',
        'A link is your shortcut on this computer. It gives nobody else permission to read the files.',
        'Choose Link a folder. Normally you select the folder in Windows. This exercise supplies it for us.',
        'Check both names. Assembly handovers is the folder and Practice company is its parent.',
        'The path shows where we are. We have started at the top of Assembly handovers.',
        'Up one folder is unavailable here. This shortcut starts at the folder you chose.',
      ],
    },
    {
      title: 'Find the second shift workbook',
      detail:
        'Select **Read me.txt** once. It points to **Second shift**. Close the preview and try **WO-15** in **Search this folder**. A search here covers the folder on screen. Choose **Clear filters**, open **Second shift** and check the path. Search again, then narrow **File type** to **Office files**. Enter **WO-15 & Excel** to require both terms. Select **WO-15 kit list.xlsx** once to preview it.',
      cues: [
        'Select Read me.txt once. A single click lets us read a supported local file here.',
        'The note points to Second shift for the 14:30 handover. We need the kit list and the shift brief.',
        'Close preview. The folder stays open so we can find those two files.',
        'Enter WO-15 in Search this folder. Watch which folder is showing in the path.',
        'No matches in this folder. We are still one level above Second shift.',
        'Choose Clear filters to bring the folder names back.',
        'Open Second shift. A folder takes you inside it while a file gives you a preview.',
        'Read the path from left to right. We are inside Assembly handovers, then Second shift.',
        'Six items are visible. That includes the Previous week folder. We want this shift.',
        'Search again for WO-15. Type the hyphen as it appears in the job number.',
        'Four items match. The team has several files for this job.',
        'Set File type to Office files. This keeps the workbook and the presentation in view.',
        'Two matches remain. The kit list is a workbook and the shift brief is a slide deck.',
        'Type WO-15, an ampersand and Excel. The ampersand asks for both the job number and the file type.',
        'Select WO-15 kit list.xlsx once. A double click can open the original, so use one click for a preview.',
      ],
    },
    {
      title: 'Match the job to the right tote',
      detail:
        'Start on the **Jobs** worksheet. Match **WO-15**, **FAB-001** and serial **23** on the same row. Keep both zeros in tote **0042**. Use **Worksheet** to switch to **Tote locations**. Read across the row for 0042. The first saved list shows **12 pieces**, rack **E2**, handover **14:30**. Keep that as a first reading until you check the shift brief.',
      cues: [
        'Check the file name above the preview. A nearly identical job number appears inside this workbook.',
        'An Excel workbook can have several sheets. Worksheet tells us which one we are reading. Start on Jobs.',
        'Read the headings first. Each row connects a job, part and serial number to a tote.',
        'Watch the digits. WO-51 looks similar, but it belongs to a different part and serial number.',
        'Our row has WO-15, FAB-001 and serial 23. Read straight across that row.',
        'The tote is 0042. Keep the two starting zeros so the label will match.',
        'Choose Tote locations under Worksheet. Use the tote number to connect these two sheets.',
        'Find 0042 again. There are 12 pieces in that tote. The next row belongs to another kit.',
        'The rack shown here is E2. Write that down as our first reading.',
        'Handover is at 14:30, or two thirty in the afternoon. We still have a shift update to check.',
        'The preview shows text and saved values. Charts, pictures and full formatting need the original.',
      ],
    },
    {
      title: 'Decide whether to open Excel',
      detail:
        'Reading the saved cells is enough for this task. The video uses a simulated folder. On your computer, even **UTEM-Practice** can point to real files. **Open in Excel** looks for installed Excel. If Companion cannot find it, Windows tries the usual app for that file type. Practice shows an extra warning. Outside practice the original can open immediately. Choose **Cancel** here. For an authorized edit, save in Office, let OneDrive sync and refresh the folder in Companion.',
      cues: [
        'Read the practice warning. On your computer a linked file can be real even while Companion is in practice.',
        'This example is in practice, so Open in Excel shows a warning first. Outside practice it can open immediately.',
        'Read the filename in the warning. This is the team workbook we selected.',
        'Saving in Excel may share your edits through OneDrive. Only edit when you have permission.',
        'Open original uses Excel if Companion can find it. Otherwise Windows tries the usual app for workbooks.',
        'Choose Cancel. We only needed the saved numbers. No desktop app opens in this exercise.',
        'The preview stays on the tote row. After an authorized edit, save in Excel, let it sync and refresh here.',
        'Close preview. Now we need the other file mentioned in the handover note.',
      ],
    },
    {
      title: 'Read the online shift update',
      detail:
        'Change the search to **WO-15** and set **File type** to **All items**. Companion leaves macro workbooks closed. Choose **WO-15 shift brief.pptx**. An online-only file may need a download. Choose **Load preview**. If the folder is unavailable, check OneDrive and File Explorer before choosing **Try preview again**. Confirm the job on **Slide 1** and read **Slide 2** for the change.',
      cues: [
        'Remove the Excel term and leave WO-15. The shift brief should be back in the list.',
        'Choose All items to see the other formats the team keeps with this job.',
        'Look at WO-15 counts.xlsm. The final m identifies a workbook that can contain macros.',
        'Companion leaves this type closed. We can finish the task with the ordinary kit list and the slide deck.',
        'Select WO-15 shift brief.pptx once. The cloud icon tells us this file is online only.',
        'Online only means we can see the name before the contents are available on this computer.',
        'OneDrive may need to download the presentation. Check that you have a connection before loading it.',
        'Choose Load preview when you are ready to retrieve this file.',
        'Our connection dropped. Check OneDrive and see whether the folder still opens in File Explorer.',
        'The practice connection is back. Choose Try preview again to load the same file.',
        'This PowerPoint presentation has more than one slide. We are looking at slide 1.',
        'Check WO-15, FAB-001 and serial 23. This brief applies to the job we found in Excel.',
        'Choose Slide 2. Look for a change that affects the rack we wrote down.',
        'E2 is reserved for incoming parts. Pause before sending anyone to that rack.',
        'The note says tote 0042 moved. The tote number still matches our kit.',
        'The team asks us to check the updated kit list. We need a fresh reading from that workbook.',
        'Open in PowerPoint is available for the full presentation. The saved text answers our question here.',
        'Close preview and keep the folder open. Watch what happens when the workbook changes.',
      ],
    },
    {
      title: 'Refresh after a teammate moves the tote',
      detail:
        'Select **WO-15 kit list.xlsx** again. A teammate has saved a new rack location since the folder loaded. If Companion reports that the file changed, choose **Refresh** and check that you are still in **Second shift**. Choose **Newest first** under **Sort files**. Reopen the kit list and match the job and tote again. On **Tote locations**, read the new rack, piece count and time before telling the next shift.',
      cues: [
        'A teammate has updated the kit list since we loaded this folder. Select the workbook again.',
        'Companion detected a change. The old selection can no longer show us a reliable preview.',
        'Open in Excel is unavailable for this stale selection. We need to choose the current file.',
        'Choose Refresh to read the folder again. Give OneDrive time to sync if changes are still pending.',
        'Check the path. We are still in Second shift and the old preview is gone.',
        'Choose Newest first under Sort files. A recent change can help us find a file quickly.',
        'Check the exact job number and the file type before opening it. The date alone cannot identify a kit.',
        'Select WO-15 kit list.xlsx again to see its updated contents.',
        'On Jobs, confirm the same part and serial number. WO-15 still points to tote 0042.',
        'Switch to Tote locations. Pause here and find the new rack before we read it together.',
        'The new rack is W4. Cross out E2 on your practice notes.',
        'Read the full handover back. Tote 0042, twelve pieces, rack W4, at 14:30.',
        'Close preview. We have the location. Now check which drawing the job carries.',
      ],
    },
    {
      title: 'Check the drawing pinned to the job',
      detail:
        'Return to **Controlled documents**. The **Library** shows **DW-15 Rev B**. Choose **Pinned to work** and match **FAB-001**, **WO-15**, serial **23** and **20 WELD**. This earlier job still has **Rev A**. A pin keeps a specific approved copy. Ask a supervisor about the revision warning before using that drawing. Changing the working spreadsheet leaves the pin alone.',
      cues: [
        'Choose Controlled documents. A working spreadsheet and a drawing approved for production answer different questions.',
        'Open Library to check the latest approved drawing for the bracket.',
        'We still see DW-15 revision B. Changing the rack in the workbook did not revise this drawing.',
        'Choose Pinned to work. A pin keeps the exact revision issued to a particular job.',
        'Check all four details together. Part FAB-001, job WO-15, serial 23, operation 20 WELD.',
        'This job still carries DW-15 revision A. The library showed revision B.',
        'Ask a supervisor to review this warning before using the drawing. The shift brief cannot approve a revision.',
        'Return to SharePoint. We will remove the shortcut we added for this exercise.',
      ],
    },
    {
      title: 'Remove only the shortcut',
      detail:
        'Return to **SharePoint**. Check **Assembly handovers** under **Linked folder**. Open **Second shift**, then use **Up one folder** to return. Choose **Remove link** and confirm only after checking the folder name. If it is the wrong one, choose **Cancel**. Removing the shortcut leaves the team files, OneDrive sync and approved copies in place. Return to **Controlled documents → Pinned to work** and verify the same drawing remains.',
      cues: [
        'Our shortcut is still here. Check the company and folder before removing a link.',
        'Open Second shift once more to see where the shared files live.',
        'The path ends in Second shift. That is a folder inside the shortcut.',
        'Choose Up one folder to go back to the top of the linked folder.',
        'Check the name Assembly handovers. This is the shortcut we added at the start.',
        'Choose Remove link. Companion asks which shortcut you intend to remove.',
        'Read the folder name in the question. If it is the wrong one, choose Cancel.',
        'This affects your Companion shortcut on this computer. The team files and approved copies stay in place.',
        'Confirm Remove link for Assembly handovers. This leaves OneDrive sync alone.',
        'Read the confirmation. Link removed. Your files are unchanged.',
        'The starting screen returns because this was our only shortcut. You can link the folder again if needed.',
        'Choose Controlled documents to check that the job still has its drawing.',
        'Return to Pinned to work and find WO-15 again.',
        'Revision A is still pinned. Report the tote at W4 and ask your supervisor about the drawing warning.',
      ],
    },
  ],
  practice:
    'Pause when the shift brief says the tote moved. You have WO-15, FAB-001 and serial 23. The first list said E2. What do you check before sending a teammate to collect the kit? Give them the tote number, count, rack and time. What should you do about the drawing warning?',
  check:
    'Refresh Second shift and reopen WO-15 kit list.xlsx. Jobs points to tote 0042. Tote locations now shows 12 pieces at W4 for 14:30. WO-15 keeps DW-15 Rev A while the library shows Rev B. Ask a supervisor to check before using the drawing.',
  outcome:
    'You can find the current tote location, explain what opening an original can change and remove a personal shortcut while keeping the job’s approved copy.',
  warning:
    'A linked file can be real even in practice. A single click previews a supported file. Opening an original in Office can let you change the team’s file.',
  tip: 'Use Ctrl+F to return to folder search. If the preview is partial or omits a chart you need, check the original with someone authorized to open it.',
  related: ['overview-documents', 'use-documents', 'course-documents'],
});
