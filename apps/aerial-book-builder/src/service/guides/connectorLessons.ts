export const connectorLessons = [
  {
    id: 'overview-agent-api',
    page: 'agent-api',
    kind: 'overview',
    title: 'Agent connections overview',
    summary:
      'Choose which records a local AI agent can read and stop an approval left open on another device.',
    terms:
      'introduction tour basics connected tools pilot opt in AI MCP revoke access remove approval supervisor team activity history',
    steps: [
      [
        'Start with your own sign-in',
        'Open **Agent connections** in the enrolled desktop while online. The company must select you for the pilot. If the page is missing, ask an administrator to check your access.',
      ],
      [
        'Choose only the tools you need',
        'Select up to four tools. **Find inventory** shares matches and stock. **View part details** adds availability and lead time. **Explain demand** gives quantities and need dates. **View Work Order components** shows direct parts. Depending on your access, you may also see Procedures, Skills and Kanban tools.',
      ],
      [
        'Check for an earlier approval',
        'Choose **Refresh** and look under **Your active approvals**. Check the name, tools and expiry. A new approval replaces your previous one, even on another device.',
      ],
      [
        'Stop access you no longer need',
        'Choose **Revoke** beside the approval and check it again before choosing **Confirm revocation**. If you are using this connection on the current page, choose **Disconnect** instead.',
      ],
      [
        'Verify the result',
        'Look for **No active approvals** and a **Revoke access** entry marked **Allowed** under **Your recent activity**. If the reply was lost, check the original expiry and choose **Retry revocation**. This can only stop the original approval.',
      ],
    ],
    outcome: 'You can tell what a connection permits and confirm when that approval has ended.',
    warning:
      'Use a company-approved client. The AI provider may keep answers it already received. Revoking access prevents future reads.',
    tip: 'Supervisors can select **Review team access as a supervisor** to check and revoke a team approval. Use **Next approvals** for older approvals and **Refresh** for the newest. Each employee must approve their own agent.',
    related: ['use-agent-api', 'connection'],
  },
  {
    id: 'use-agent-api',
    page: 'agent-api',
    title: 'Connect an agent for an Inventory lookup',
    summary:
      'Give an approved local agent just the Find inventory tool, check the source of its answer and disconnect.',
    terms:
      'AI MCP connection_info process code pair local client read only allow 10 minutes scopes find_inventory part number stock citation generation expired disconnect',
    steps: [
      [
        'Get a fresh process code',
        'Start the approved Companion connector in your local agent on this computer. Run **connection_info**. Open **Agent connections** under your own sign-in and paste the **locator** into **Process code** within two minutes.',
      ],
      [
        'Limit the lookup',
        'Select only **Find inventory**. Leave all other tools clear. Choose **Allow for 10 minutes** and check that the connected panel lists only Find inventory. Keep this page open.',
      ],
      [
        'Ask for a part and its source',
        'In the agent, ask “Find FAB-001 and cite the Inventory part number, planning date and generation.” Use a part you may share. An answer contains up to ten matches. Narrow your search if more are available.',
      ],
      [
        'Compare the answer',
        'Find **Last answer** on this page. Check the part number, planning date and generation against the agent’s citation. If the source is stale, offline or missing a stock unit, verify the quantity and unit with the person responsible before using the answer.',
      ],
      [
        'Disconnect and check the history',
        'Select **Disconnect**. Check for **No active approvals** and review the **Find inventory** and **Revoke access** rows. In the Generation column, expand the first 12 characters to see the full source identifier.',
      ],
      [
        'Open the original record',
        'Under **Last answer**, choose **Check FAB-001 in Inventory** for this example. Confirm the description and quantities in Part details. Check whether Inventory refreshed if the figures differ.',
      ],
    ],
    outcome: 'You can verify a cited part in Inventory after the agent’s access has ended.',
    warning:
      'Never paste a password or session key into chat. Enter only the process code from the local client you started.',
    tip: 'If the code expires, run **connection_info** again. Leaving the page stops the local connection. After an interruption, return and revoke any remaining approval.',
    related: ['overview-agent-api', 'find-part', 'stock-detail'],
  },
] as const;

export const connectorCaptions = {
  'overview-agent-api': [
    'Open Agent connections under your own sign-in to see what an approved local agent can read.',
    'Each tool shares different records. Select only the tools you need.',
    'An earlier approval can still be active on another device. Check the name, expiry and tools.',
    'Choose Revoke if this approval is no longer needed.',
    'Confirm revocation to block further reads. Earlier answers may stay with the AI provider.',
    'No active approvals means your earlier connection can no longer read records.',
    'Check that Revoke access was allowed in your recent activity.',
  ],
  'use-agent-api': [
    'Use an approved local agent. Open Agent connections on the same computer.',
    'Run connection_info in the agent. Enter its process code here within two minutes.',
    'Select only Find inventory for a part number and stock lookup.',
    'Allow access for up to ten minutes. Keep this page open.',
    'Check the expiry and the one tool you approved. Ask the agent to find FAB-001 and cite its source.',
    'Match the part, planning date and generation to the Inventory citation in the answer.',
    'Disconnect as soon as you have the result.',
    'Confirm that no approvals remain active.',
    'Check the Find inventory row for the outcome and the start of the generation identifier.',
    'Use the link under Last answer to open FAB-001 in Inventory.',
    'Check the original part details before relying on the answer.',
  ],
} as const;
