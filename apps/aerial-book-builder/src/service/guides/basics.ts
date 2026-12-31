import type { Guide } from './guide';

export const basics: Guide[] = [
  {
    id: 'welcome',
    page: 'basics',
    title: 'Get started in Companion',
    summary: 'Find a part, open the work it belongs to and come back to your place.',
    terms: 'home navigation toolbar menus tutorial tour shortcuts F1 previous screen',
    steps: [
      [
        'Check the window',
        'Look for the UTEM-Practice banner before trying a change. In the shared window, check the connection and the most recent pc/MRP source check.',
      ],
      [
        'Find a part',
        'Open **Inventory** and type its number or a few words from the description. Choose the part number to open its details.',
      ],
      [
        'Go to the next task',
        'Use **Open BOM** for the assembly or **Request quote** to ask for pricing. The navigation groups related tasks under **Production**, **Purchasing** and **Engineering**.',
      ],
      [
        'Come back',
        'Choose **Back** to return to the previous screen. Close the part details when you want the full list.',
      ],
    ],
    outcome: 'You can move from a part to its work without typing the number again.',
    tip: 'With the side menu, use Ctrl+K to find a page. Press F1 for help from the current screen. Close Help to continue working in the same place.',
    related: ['navigation', 'find-part', 'connection', 'updates'],
  },
  {
    id: 'navigation',
    page: 'basics',
    revision: {
      number: 2,
      step: 'Use the top menus',
      note: 'Menu layout is now a personal choice under Settings → Navigation.',
    },
    title: 'Find a page or switch back to the top menus',
    summary: 'Choose how much space the side menu takes and jump straight to a task.',
    terms:
      'navigation settings search pages Ctrl K sidebar left side menu drawer top menu toolbar expand collapse compact hide show restore layout keyboard shortcut',
    steps: [
      [
        'Make more room',
        'Use **Collapse side menu** by the logo for icons only. Point to an icon to see its name. Use **Expand side menu** to bring the labels back. In a narrow window, use **Open side menu** and press Escape to close it.',
      ],
      [
        'Find a task',
        'With the side menu layout, press Ctrl+K or use **Find a page**. Type “work orders” and select **Work Orders**. To find instructions from that same field, enter “help work orders” and press Enter.',
      ],
      [
        'Use the top menus',
        'In **Settings → Navigation**, check **Use Top Menus**. Choose a department across the top to see its tasks. Use **Back** to return to your work.',
      ],
      [
        'Restore the side menu',
        'Clear **Use Top Menus** in **Settings → Navigation** to bring back page search. Companion remembers your layout for your sign-in on this computer. Practice keeps its own choice.',
      ],
    ],
    outcome:
      'You can move between pages, reclaim space for a large table and choose the navigation layout you prefer.',
    tip: 'F1 opens the documentation from either layout. Escape returns you to your work.',
    related: ['welcome', 'find-part', 'updates'],
  },
  {
    id: 'connection',
    page: 'basics',
    title: 'Check the connection and the age of inventory',
    summary: 'Tell offline results, an unchanged source and a failed refresh apart.',
    terms:
      'wifi reconnect disconnected access unavailable database lost connection network missing blank results shared part classifications failed local stale inventory offline server last checked data old sales orders refresh setup incomplete',
    steps: [
      [
        'Check Inventory',
        'Open **Inventory** and read the connection message. **Connected** means the shared service is responding. An offline result is the last information this device received.',
      ],
      [
        'Compare the dates',
        'The capture time tells you when the displayed data was published. The latest pc/MRP check can be newer. **PCMRP checked, data unchanged** means the service checked successfully and found no new data.',
      ],
      [
        'Request the current view',
        'Reconnect to the staff network, then choose **Refresh**. This asks Companion for its current view. The shared service checks pc/MRP on its own schedule, normally every 30 minutes.',
      ],
      [
        'Follow the message',
        'For **Access unavailable**, verify your sign-in with your administrator. For **Service setup is incomplete**, open the company installer on this Windows profile. If a source check failed, give support the last successful check time and the exact message.',
      ],
    ],
    outcome: 'You know whether the device is connected and when the source data was last verified.',
    warning:
      'A blank list while disconnected does not prove the part is missing. Confirm current stock before ordering or promising delivery.',
    related: ['password', 'invite'],
  },
  {
    id: 'updates',
    page: 'basics',
    title: 'Check the version and finish an update',
    revision: {
      number: 2,
      step: 'Read the changelog',
      note: 'Search changes in this version and earlier builds without leaving your work.',
    },
    summary: 'See the build running on this computer and whether another one is waiting.',
    terms:
      'current version number upgrade latest stable trial channel candidate refresh app installer download changelog release notes what changed what’s new',
    steps: [
      [
        'Open the version menu',
        'Choose the version number beside the Companion name. **Running version** identifies the program open now.',
      ],
      [
        'Check the update result',
        'Look at **Update channel** and **Last check**. A downloaded version may be waiting to install. **Refresh status** rereads the last result saved on this computer.',
      ],
      [
        'Read the changelog',
        "Choose **What's new**. Look for **Running version**, filter by version or search for a screen. Join terms with & to narrow the list. Press Escape to return to your work.",
      ],
      [
        'Finish your work',
        'Save current drafts and close all Companion windows on this computer, including practice windows. Allow the updater to finish before reopening.',
      ],
      [
        'Check again',
        'Open Companion and compare **Running version** with the version you expected. If a check failed or never completed, share the result and channel with support.',
      ],
    ],
    outcome: 'The running number confirms which version you are actually using.',
    tip: 'The version is available even when the office service is offline. A missing update result can mean this installation has yet to record a check.',
    related: ['connection', 'suggest'],
  },
  {
    id: 'suggest',
    page: 'basics',
    title: 'Send an improvement idea',
    summary: 'Describe a problem or a faster way to do a task for your Companion administrator.',
    terms: 'suggestions box feedback report issue bug feature request problem idea',
    steps: [
      [
        'Open the suggestion box',
        'Choose **Suggest an improvement**. If it is missing, ask whether you have **Send suggestions** access.',
      ],
      [
        'Describe what happened',
        'Describe your steps, what you expected and what happened. Leave passwords and private details out. Review the preview. Clear **Include screen details** to omit it. Administrators still see your account and submission time.',
      ],
      [
        'Send and check',
        'Choose **Send suggestion** and look for **Suggestion sent**. If sending failed, review the message and use **Retry sending** when available.',
      ],
    ],
    outcome: 'The suggestion is available to your Companion administrator.',
    tip: 'Administrators with access can open **Settings → Suggestions** and copy an entry or a page of feedback.',
    related: ['updates', 'permissions'],
  },
];

export const settings: Guide[] = [
  {
    id: 'password',
    page: 'settings',
    title: 'Sign in or change your password',
    summary: 'Activate a Companion username or update an existing Companion password.',
    terms: 'login log in temporary password reset forgotten account employee sign out',
    steps: [
      [
        'Use your own sign-in',
        'Run the company Setup.exe under your Windows profile. If you received a Companion username and temporary password, use those in the Companion sign-in prompt.',
      ],
      [
        'Choose a personal password',
        'When prompted, enter a password between 15 and 128 characters, then repeat it. Spaces are allowed. Choose **Save password**.',
      ],
      [
        'Change it later',
        'For a Companion account, open **Settings → My account**. Enter the current password, enter and confirm the new one, then choose **Save password**.',
      ],
      [
        'Check access',
        'Return to **Inventory** and check for **Connected**. If you forgot the password, ask an authorized colleague to issue a new temporary password.',
      ],
    ],
    outcome: 'Your own account opens the areas your administrator enabled.',
    warning:
      'Existing Windows accounts use Windows to change their passwords. Never put a password into a suggestion or a support request.',
    related: ['connection', 'invite'],
  },
  {
    id: 'invite',
    page: 'settings',
    title: 'Set up a new employee with a temporary password',
    summary: 'Create access in Settings, then have the employee run the company installer.',
    terms:
      'invite create account user setup.exe new computer workstation onboarding install password login employee name create employee button disabled missing requirements',
    steps: [
      [
        'Open the user list',
        'With **Manage users** access, go to **Settings → Users**. Check whether the employee is already listed before choosing **Add employee**.',
      ],
      [
        'Choose the sign-in method',
        'Choose **Companion username and password**. Enter the employee’s name and unique username. Choose **Generate password** or enter at least 15 characters. If **Create employee** is disabled, check **Before you continue** above the button. The list updates as you correct each field.',
      ],
      [
        'Check the permissions',
        'Enable only the tasks the employee needs. Choose **Create employee** and confirm that the correct name appears in the list. Give the sign-in details to the employee privately.',
      ],
      [
        'Finish on the employee’s computer',
        'Have the employee run the company Setup.exe on the staff network under their own Windows profile. They sign in with the temporary password and choose a personal one. Confirm **Inventory** says **Connected**.',
      ],
    ],
    outcome: 'The employee can open Companion with an individual account.',
    tip: 'For a forgotten Companion password, edit the existing employee, choose **Issue a temporary password**, then **Reset password**.',
    related: ['permissions', 'password', 'connection'],
  },
  {
    id: 'permissions',
    page: 'settings',
    title: 'Change employee permissions',
    summary: 'Control which tasks an employee can perform, including Engineering approval.',
    terms:
      'allow access disabled missing button unauthorized user rights admin remove employee role assign types edit preliminary bom release',
    steps: [
      [
        'Find the right account',
        'With **Manage users** access, open **Settings → Users**. Check the employee’s account and choose **Edit**.',
      ],
      [
        'Choose the work',
        'Grant **Assign existing part types** for routine changes. The permission to add and remove part types also controls the planning screens. Engineering drafts and approvals have separate permissions.',
      ],
      [
        'Review sensitive access',
        'Grant **Manage users** only to someone who should be able to change other employees’ access. To disable an account, clear **Allow this employee to use Companion**.',
      ],
      [
        'Save the change',
        'Choose **Save access**. Review the updated row and have the employee verify the intended task after signing in.',
      ],
    ],
    outcome: 'The user list reflects the employee’s access and allowed tasks.',
    related: ['invite', 'assign-type', 'part-types', 'purchase-permissions'],
  },
  {
    id: 'part-types',
    page: 'settings',
    title: 'Set up part types and where shortages go',
    summary:
      'Choose make or buy, which planning lists show the type and what opens from Shortages.',
    terms:
      'part category color add remove delete visibility destination type routing settings make buy purchased in house decal default lead days',
    steps: [
      [
        'Choose a type',
        'Open **Settings → Part types**. Choose **Edit** for an existing type or **Add part type** to create one. If you see only **View**, ask about permission to manage types.',
      ],
      [
        'Set the shared defaults',
        'Check the name, color and default lead days. Under **Make or buy**, choose **Make in-house**, **Buy from supplier** or **Automatic** based on how the shop supplies these parts.',
      ],
      [
        'Choose the screens',
        'Check the production lists, **Purchasing MRP** and **Shortages** options. Set **Shortages action destination** for the task employees normally do next. The part number still opens Inventory.',
      ],
      [
        'Save and verify',
        'Choose **Save Part Type** or **Create Part Type**. Verify the row and check the affected planning screen using a part of this type with a shortage.',
      ],
    ],
    outcome: 'The classification and screen choices are shared with other employees.',
    warning:
      'Changing make or buy can affect material requirements for every part of this type. A type still in use cannot be deleted.',
    related: ['assign-type', 'permissions'],
  },
  {
    id: 'printer',
    page: 'settings',
    title: 'Set a preferred printer and copies',
    summary:
      'Choose different defaults for Books, Production Reports and Work Orders on this computer.',
    terms: 'print preferences windows configure ricoh staple copies packets default printer',
    steps: [
      [
        'Find the printer',
        'Open **Settings → Printing**. Choose **Refresh printers** if a newly installed Windows printer is missing.',
      ],
      [
        'Set the starting values',
        'Find the document you print. Choose a **Preferred printer** or **Choose when printing**. Set the copy count for that document.',
      ],
      [
        'Save and check',
        'Choose **Save print preferences**. Open the print choices for a new document and verify its printer and copy count before sending.',
      ],
    ],
    outcome: 'New print requests on this workstation start with the saved choices.',
    tip: 'Copies per packet controls how many sets print. The assembly quantity is a separate entry on the Work Order.',
  },
];
