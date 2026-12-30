import { createRemoteFetch } from '../lib/remoteFetch';
import type { CreateClientConfig } from './generated/client.gen';

const ORIGIN = 'https://pcmrp-pilot.invalid';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const pilotFetch = createRemoteFetch({
  namespace: 'pilot',
  origin: ORIGIN,
  read: new RegExp(
    `^/(policy|reports/${UUID}(/artifact)?|inventory-areas(/history/[1-9][0-9]{0,17})?)$`,
  ),
  post: new RegExp(`^/(policy|reports(/${UUID}/retry)?|inventory-areas)$`),
  bodyLimit: 4096,
  responseLimit: (path, status) => (path.endsWith('/artifact') && status === 200 ? 1048576 : 8192),
});

export const createClientConfig: CreateClientConfig = () => ({
  baseUrl: ORIGIN,
  fetch: pilotFetch,
  redirect: 'error',
  credentials: 'omit',
  // Failed writes are ambiguous; only the caller may explicitly retry them.
  sseMaxRetryAttempts: 1,
});
