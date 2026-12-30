import type { CreateClientConfig } from './generated/client.gen';

// Test fixture only. The retained generated files keep their original import.
// The compatibility owner supplies a pipe-backed fetch before calling the SDK.
export const createClientConfig: CreateClientConfig = (config) => ({
  ...config,
  baseUrl: 'https://pcmrp-pilot.invalid',
  fetch: async () => {
    throw new Error('Compatibility fetch was not installed');
  },
});
