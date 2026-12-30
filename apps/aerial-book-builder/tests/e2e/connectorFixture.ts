import type { Page } from '@playwright/test';

// This synthetic process exists only in the recorder's browser. It has no native or network transport.
export const exampleCode = '3141-012345abcdef';

type Call = {
  method: string;
  params: {
    action?: string;
    path?: string;
    body?: string;
    commandId?: string;
    connection_id?: string;
    locator?: string;
    scopes?: string[];
    reply?: {
      request_id: string;
      answer?: {
        records: {
          tool: string;
          procedure_id?: string;
          revision?: string;
          items?: { part_number?: string; procedure_id?: string }[];
        };
      };
    };
  };
};

export async function registerConnectorFixture(
  page: Page,
  {
    existingApproval = false,
    loseRevokeReply = false,
    procedure,
  }: {
    existingApproval?: boolean;
    loseRevokeReply?: boolean;
    procedure?: 'find_procedures' | 'procedure_steps';
  } = {},
) {
  await page.addInitScript(
    ({ code, existingApproval, loseRevokeReply, procedure }) => {
      // Wait for the ordinary service-inventory fixture regardless of init script order.
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          const host = window as unknown as {
            __TAURI_INTERNALS__: { invoke(command: string, args: Call): Promise<unknown> };
            __beforeNext?: () => Promise<void>;
            __beforeRevoke?: () => Promise<void>;
            __procedureConsent?: () => Promise<'current' | 'revoked' | 'changed'>;
            __inventoryScenario: { generation: string; revision: string; planningDate: string };
          };
          const scenario = host.__inventoryScenario;
          if (!scenario || !host.__TAURI_INTERNALS__) return;
          const original = host.__TAURI_INTERNALS__.invoke;
          const employee = 'Jordan Lee';
          const connection_id = crypto.randomUUID();
          const request_id = crypto.randomUUID();
          const expires_at = new Date(Date.now() + 600_000).toISOString();
          const tool = procedure ?? 'find_inventory';
          const part = 'FAB-001';
          const target = {
            procedure_id: 'INS-10',
            revision: '3',
            title: 'Verify clip spacing',
            station: 'Bay 4',
          };
          const query =
            tool === 'procedure_steps'
              ? { tool, procedure_id: target.procedure_id, revision: '3', start_step: 1 }
              : { tool, query: procedure ? 'clip' : part };
          let approved = existingApproval;
          let opened = false;
          let sent = false;
          let lostCommand: string | undefined;
          let release: (() => void) | undefined;
          const event = (operation: string) => ({
            event_id: crypto.randomUUID(),
            occurred_at: new Date().toISOString(),
            employee,
            operation,
            outcome: 'released',
            generation_id: !procedure && operation === tool ? scenario.generation : null,
          });
          const recent = existingApproval ? [event('connect')] : [];

          host.__TAURI_INTERNALS__.invoke = async (command, args) => {
            if (command !== 'sidecar_call') return original(command, args);
            const { method, params } = args;
            if (method === 'service.agent') {
              if (params.action === 'available') return true;
              if (params.connection_id !== connection_id) throw new Error('Unrecognized approval');
              if (params.action === 'close') {
                opened = false;
                release?.();
                return null;
              }
              if (!approved) throw new Error('The approval has ended');
              if (
                params.action === 'open' &&
                params.locator === code &&
                params.scopes?.join() === tool
              ) {
                opened = true;
                return null;
              }
              if (opened && params.action === 'next') {
                if (sent && procedure && host.__beforeNext) {
                  await host.__beforeNext();
                  throw new Error('Synthetic pipe closed');
                }
                if (sent)
                  return new Promise<null>((resolve) => {
                    release = () => resolve(null);
                  });
                sent = true;
                return { request_id, query };
              }
              const result = params.reply?.answer?.records;
              if (
                opened &&
                params.action === 'reply' &&
                params.reply?.request_id === request_id &&
                result?.tool === tool &&
                (tool === 'find_inventory'
                  ? result.items?.[0]?.part_number === part
                  : tool === 'find_procedures'
                    ? result.items?.[1]?.procedure_id === target.procedure_id
                    : result.procedure_id === target.procedure_id && result.revision === '3')
              )
                return null;
              throw new Error('Unexpected local agent request');
            }
            if (method !== 'service.http' || !params.path?.startsWith('/agent-tools/'))
              return original(command, args);

            const body = JSON.parse(params.body ?? '{}');
            const reply = (value: object) => ({
              status: 200,
              headers: { 'Content-Type': 'application/json' },
              bodyBase64: btoa(
                JSON.stringify({
                  contract: 'companion-v1',
                  context: body.expected_context,
                  ...value,
                }),
              ),
            });
            if (params.path === '/agent-tools/connections') {
              const consent =
                procedure && sent && approved && !body.team
                  ? await host.__procedureConsent?.()
                  : undefined;
              return reply({
                revision: approved ? '1' : recent.length ? '2' : '0',
                access_revision: consent === 'changed' ? '2' : '1',
                system_revision: '1',
                connections:
                  approved && consent !== 'revoked'
                    ? [{ connection_id, employee, expires_at, scopes: [tool] }]
                    : [],
                more_connections: false,
                recent,
              });
            }
            if (
              params.path === '/agent-tools/connect' &&
              !approved &&
              body.scopes.join() === tool
            ) {
              approved = true;
              recent.unshift(event('connect'));
              return reply({ connection_id, expires_at, revision: '1' });
            }
            if (
              params.path === '/agent-tools/revoke' &&
              lostCommand &&
              params.commandId === lostCommand &&
              body.connection_id === connection_id
            )
              return reply({ connection_id, expires_at: null, revision: '2' });
            if (!approved || body.connection_id !== connection_id)
              throw new Error('Missing approval');
            if (params.path === '/agent-tools/revoke') {
              await host.__beforeRevoke?.();
              approved = false;
              recent.unshift(event('revoke'));
              if (loseRevokeReply) {
                lostCommand = params.commandId;
                throw new Error('Synthetic lost reply');
              }
              return reply({ connection_id, expires_at: null, revision: '2' });
            }
            if (
              params.path === '/agent-tools/read' &&
              opened &&
              sent &&
              body.request_id === request_id &&
              body.query.tool === tool &&
              Object.entries(query).every(([name, value]) => body.query[name] === value) &&
              !recent.some((row) => row.operation === tool)
            ) {
              recent.unshift(event(tool));
              if (procedure)
                return reply({
                  request_id,
                  answer: {
                    source: { observed_at: new Date().toISOString() },
                    records:
                      tool === 'find_procedures'
                        ? {
                            tool,
                            screen: 'Procedures',
                            items: [{ ...target, procedure_id: 'INS-19', revision: '1' }, target],
                            truncated: true,
                          }
                        : {
                            ...target,
                            tool,
                            screen: 'Procedures',
                            language: 'en',
                            total: 1,
                            next_step: null,
                            steps: [
                              {
                                number: 1,
                                title: 'Short excerpt',
                                instruction: 'Agent excerpt only',
                                expected: 'Match',
                                warning: null,
                                critical: false,
                                has_media: true,
                                has_link: false,
                                has_check: true,
                              },
                            ],
                          },
                  },
                });
              return reply({
                request_id,
                answer: {
                  source: {
                    generation_id: scenario.generation,
                    policy_revision: scenario.revision,
                    business_date: scenario.planningDate,
                    last_load: '2026-10-08T12:00:00Z',
                    is_stale: false,
                    offline: false,
                  },
                  quantity_basis: 'inventory units',
                  records: {
                    tool,
                    screen: 'Inventory',
                    items: [
                      {
                        part_number: part,
                        description: 'Boom mounting bracket',
                        part_type: 'CNC Plasma',
                        stock_unit: null,
                        on_hand: -2,
                      },
                    ],
                    total: 1,
                    truncated: false,
                  },
                },
              });
            }
            throw new Error('Unexpected agent service request');
          };
        },
        { once: true },
      );
    },
    { code: exampleCode, existingApproval, loseRevokeReply, procedure },
  );
}
