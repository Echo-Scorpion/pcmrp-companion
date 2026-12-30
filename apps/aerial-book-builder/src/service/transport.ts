import { createRemoteFetch } from '../lib/remoteFetch';
import { canonicalUuid } from '../lib/remoteProtocol';
import { readCapacityOccupied } from './readCapacity';
import { catalogPath, catalogReads } from './catalogReads';
import { pause } from '../pilot/lifecycle';
import type { CreateClientConfig } from './generated/client.gen';

const ORIGIN = 'https://pcmrp-service.invalid';
const localAdmissionWaitMs = [25, 50, 100, 200, 400, 500];
const nativeFetch = createRemoteFetch({
  namespace: 'service',
  origin: ORIGIN,
  read: /^\/(policy|events\/poll)$/,
  post: /^\/(inventory\/(query|detail|filters|where-used|assemblies|components|work-order-components)|sales-orders\/search|workspace\/lookup|profile\/status|profile\/change|profile\/require-mfa|users\/language|users\/(access|list|requests|decide-request|search-accounts|systems|configure-systems|configure-catalog|save|create-managed|reset-password)|suggestions\/(list|submit)|engineering\/bom\/(open|save|workspace|command|analysis)|quotes\/(list|detail|create|create-batch|reply|reply-batch)|purchase-orders\/(list|detail|report|save|command)|library\/(status|query|content)|reports\/(prepare|status|table|generate|job-status|pdf-content)|work-orders\/(bom|prepare|generate|job-status|pdf-content)|books\/(prepare|generate|job-status|pdf-content|print-claim)|policy\/(classifications|part-lead|type-default|part-types\/(create|update|delete))|inventory\/supply-preview|inventory\/plan-review|inventory\/plan-action|purchase-orders\/promise-score|inventory\/count-reviews|inventory\/lot-trace|inventory\/policy-preview|inventory\/recount|users\/navigation|suggestions\/mine|suggestions\/review|operations\/recovery|operations\/readiness|operations\/trace|operations\/binder-history|operations\/binder-check|dispatch\/sources|dispatch\/preview|dispatch\/queue|dispatch\/job|dispatch\/receipt|dispatch\/release|dispatch\/action|sales\/orders|sales\/customers|sales\/source|sales\/parts|sales\/list|sales\/detail|sales\/report|sales\/change|sales\/save-customer|documents\/list|documents\/detail|documents\/content|documents\/upload|documents\/approve|documents\/withdraw|documents\/pin|forms\/list|forms\/detail|forms\/approve|forms\/withdraw|forms\/issue|forms\/respond|lean\/cards|lean\/procedures|lean\/procedure|lean\/procedure-log|lean\/sop-(capture|brand|approval-pdfs|posts|feedback-policy|post|pair|set-brand|set-feedback|copy|copies|impact|lifecycle|issue|placement|my-feedback|access|site-team|set-access|set-site-team|set-archived|insights|media|reviewers|requests|word|upload|start|request|decide|assign)|lean\/skills|lean\/skill-history|lean\/save-cards|lean\/confirm-labels|lean\/refill|lean\/sop-organize|lean\/save-procedure|lean\/review-procedure|lean\/record-procedure|lean\/resolve-record|lean\/save-target|lean\/assess|lean\/task-alerts|lean\/task-board|lean\/task-detail|lean\/task-options|lean\/task-set-alerts|lean\/task-assign|lean\/task-change|lean\/task-start|lean\/task-submit|lean\/skills-(library|register|definition|record|boards|witness|witness-desk|passes|class|page|illustration|file|matrices|sessions|roster|courses|plan|queue|mine|assignment|report|slips)|lean\/skills-(session|item|board|signoff|pair|pass|answer|upload|matrix|group|observation|people|course|assign|submit|check|goal)|lean\/kanban-desk|lean\/kanban-reorder|lean\/kanban-bulk|lean\/kanban-review|lean\/kanban-settings|lean\/kanban-reorder-send|picking\/jobs|picking\/sheet|picking\/command|lead-times\/query|lead-times\/history|lead-times\/review|agent-tools\/connections|agent-tools\/connect|agent-tools\/revoke|agent-tools\/read|schedule\/sources|schedule\/preview|schedule\/list|schedule\/open|schedule\/command)$/,
  bodyLimit: 256 * 1024,
  dispatch: catalogReads.dispatch,
  responseLimit: (path) =>
    path === '/events/poll' || path.startsWith('/agent-tools/') ? 65536 : 17 * 1024 * 1024,
});

// Both windows refresh their list, filter choices and open details together.
// Book preparation and classification can wait when native IPC definitively
// refused to start the HTTP worker for the original journaled command.
export const serviceFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const commandId = request.headers.get('X-PCMRP-Command-Id');
  const waitForLocalSlot =
    url.origin === ORIGIN &&
    request.method === 'POST' &&
    (url.pathname === '/books/prepare' || url.pathname === '/policy/classifications') &&
    canonicalUuid(commandId) &&
    commandId !== '00000000-0000-0000-0000-000000000000';
  const read =
    url.origin === ORIGIN &&
    ((request.method === 'GET' && url.pathname === '/policy') ||
      (request.method === 'POST' &&
        /^\/(inventory\/(query|detail|filters|where-used|assemblies|components|work-order-components)|sales-orders\/search|workspace\/lookup|profile\/status|users\/(access|list|requests|search-accounts|systems)|suggestions\/list|engineering\/bom\/(open|workspace|analysis)|quotes\/(list|detail)|purchase-orders\/(list|detail|report)|library\/(status|query|content)|reports\/(status|job-status|pdf-content)|(work-orders|books)\/(job-status|pdf-content)|inventory\/supply-preview|inventory\/plan-review|purchase-orders\/promise-score|inventory\/count-reviews|inventory\/lot-trace|inventory\/policy-preview|suggestions\/mine|operations\/recovery|operations\/readiness|operations\/trace|operations\/binder-history|dispatch\/sources|dispatch\/preview|dispatch\/queue|dispatch\/job|dispatch\/receipt|sales\/orders|sales\/customers|sales\/source|sales\/parts|sales\/list|sales\/detail|sales\/report|documents\/list|documents\/detail|documents\/content|forms\/list|forms\/detail|lean\/cards|lean\/procedures|lean\/procedure|lean\/procedure-log|lean\/sop-(capture|brand|approval-pdfs|posts|feedback-policy|copy|copies|impact|lifecycle|my-feedback|access|site-team|insights|media|reviewers|requests|word)|lean\/skills|lean\/skill-history|lean\/task-alerts|lean\/task-board|lean\/task-detail|lean\/task-options|lean\/skills-(library|register|boards|witness|witness-desk|passes|class|page|illustration|file|matrices|sessions|roster|courses|plan|queue|mine|assignment|report|slips)|lean\/kanban-desk|lean\/kanban-reorder|picking\/jobs|picking\/sheet|lead-times\/query|lead-times\/history|schedule\/sources|schedule\/preview|schedule\/list|schedule\/open)$/.test(
          url.pathname,
        )));
  let firstCatalogPause = 0;
  for (let attempt = 0; ; attempt++) {
    request.signal.throwIfAborted();
    let busyCatalog = false;
    try {
      const response = await nativeFetch(request.clone());
      if (!read || attempt === 2 || response.status !== 503) return response;
      const error = await response
        .clone()
        .json()
        .catch(() => null);
      if (!readCapacityOccupied(error, response.status)) return response;
      busyCatalog = catalogPath.test(url.pathname);
    } catch (error) {
      if (!readCapacityOccupied(error)) throw error;
      if (waitForLocalSlot) {
        const wait = localAdmissionWaitMs[attempt];
        if (wait === undefined) throw error;
        await pause(request.signal, wait);
        continue;
      }
      if (!read || attempt === 2) throw error;
    }
    // After two explicit catalog refusals, give the shared calculation
    // 800–900 ms of total backoff. Keep the first retry, attempt limit,
    // abort signal and original 900 ms maximum. Never retry a remote write.
    const delay =
      busyCatalog && firstCatalogPause
        ? 800 + Math.random() * 100 - firstCatalogPause
        : 200 * (attempt + 1) + Math.random() * 150;
    if (busyCatalog && attempt === 0) firstCatalogPause = delay;
    await pause(request.signal, delay);
  }
};

export const createClientConfig: CreateClientConfig = () => ({
  baseUrl: ORIGIN,
  fetch: serviceFetch,
  responseTransformer: catalogReads.observed,
  redirect: 'error',
  credentials: 'omit',
  sseMaxRetryAttempts: 1,
});
