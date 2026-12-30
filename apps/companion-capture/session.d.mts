export type View = {
  phase: 'idle' | 'asking' | 'ready' | 'microphone' | 'recording' | 'finishing' | 'review';
  message: string;
  stream?: MediaStream;
  video?: Blob;
  starts: number[];
};
export class Recorder {
  constructor(report: (view: View) => void);
  choose(acquireTab?: () => Promise<MediaStream>, area?: 'window' | 'monitor'): Promise<void>;
  start(): void;
  narrate(request: () => Promise<MediaStream>): Promise<void>;
  mark(): void;
  stop(): void;
  discard(): void;
  elapsed(): number;
}
