import { createClient } from '@hey-api/openapi-ts';
import { resolve } from 'node:path';
import configuration from './openapi-ts.config.ts';
import { observeStreamCancellation } from './stream-cancellation.mjs';

const config = await configuration;
await createClient(config);
await observeStreamCancellation(
  resolve('../../../../apps/aerial-book-builder/src/pilot/generated'),
);
