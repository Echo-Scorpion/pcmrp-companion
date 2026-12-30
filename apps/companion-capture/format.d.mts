export type MarkedStep = { from: number; to: number; title: string; caption: string };
export type BrowserCapture = { video: File; duration: number; steps: MarkedStep[] };
export function validateSteps(steps: MarkedStep[], duration: number): void;
export function timedSteps(starts: number[], duration: number): MarkedStep[];
export function splitAt(steps: MarkedStep[], at: number, duration: number): MarkedStep[];
export function writeCapture(
  video: Blob,
  duration: number,
  steps: MarkedStep[],
  signal: AbortSignal,
): Promise<Blob>;
export function readCapture(file: Blob, signal: AbortSignal): Promise<BrowserCapture>;
