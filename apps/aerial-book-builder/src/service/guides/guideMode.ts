import { createContext } from 'react';

export type GuideMode = 'service' | 'practice' | 'preview';

// Companion's shared header also renders in screens outside the service workspace.
export const GuideModeContext = createContext<GuideMode | null>(null);
