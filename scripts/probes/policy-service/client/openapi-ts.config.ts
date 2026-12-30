import { defineConfig } from '@hey-api/openapi-ts';

export default defineConfig({
  input: '../../../../contracts/pilot/openapi.json',
  output: '../../../../apps/aerial-book-builder/src/pilot/generated',
  plugins: [
    '@hey-api/typescript',
    '@hey-api/sdk',
    {
      name: '@hey-api/client-fetch',
      runtimeConfigPath: '../../../../apps/aerial-book-builder/src/pilot/transport.ts',
    },
  ],
});
