export const productionCaptions = {
  'book-components': [
    'Start with the correct sales order and check the unit.',
    'Expand the frame assembly to follow its components.',
    'Compare the part and quantity in this branch with the packet you need.',
    'Use Force WO only when this assembly requires a Work Order regardless of available stock.',
    'Confirm the part stayed selected after the Book updated. Check warnings again.',
  ],
  'book-print': [
    'Review every warning first. A missing drawing may require Engineering to check the packet.',
    'Accept the warnings only if you have determined the Book can proceed.',
    'Print opens the print choices. Check groups and copies before sending any pages.',
    'For a file, choose Build PDF instead.',
    'Open the generated PDF to review it before distribution.',
    'Save the retained file. If a reply is missing, check the existing job in Book history.',
  ],
  'report-history': [
    'Start with a completed PDF under Report history.',
    'Check that you can open the expected file before changing its history.',
    'Remove only this entry. Removing a report does not cancel an earlier print.',
    'Open Removed reports to find the entry again.',
    'Choose Restore next to the report you need.',
    'View PDF is available again without running a second calculation.',
  ],
  'route-shortage': [
    'Open Shortages to see parts needing attention.',
    'Filter by the part type you handle.',
    'Choose a linked number for Inventory details. Check the shortage before deciding what to do.',
    'The Open in action depends on the part type. Here it takes the part to Work Orders.',
    'Check the assembly and quantity. Opening the page has not added it to a packet.',
    'Back returns to the same filtered list.',
  ],
} as const;
