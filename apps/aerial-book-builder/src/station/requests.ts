// Browser-only student entry point. No generic Companion transport or desktop IPC is exposed.
import type {
  WitnessPreview,
  WitnessQuery,
  WitnessSignoff,
  LeanReceipt,
  ServiceContext,
  SopMediaResponse,
  StationAnswer,
  StationEntry,
  SopStaffManual,
  SopStaffManualQuery,
  StationInstructions,
  StationLesson,
  StationPage,
  StationIllustration,
} from '../service/generated/types.gen';

export type Keys = Omit<StationEntry, 'expected_context'>;
export type Answer = Omit<StationAnswer, 'expected_context'>;
type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Path = 'session' | 'manual' | 'lesson' | 'page' | 'media' | 'answer' | 'witness' | 'signoff';
type Mode = 'locked' | 'uncertain' | 'retry';
const rejected = 'This pass is unavailable. Ask the trainer to check the station and slip.';
const disconnected =
  'The training service could not be reached. Check the connection and try again.';
const lost =
  'Your answer might already be saved. Use Check my answer to verify it without a second attempt.';

export class StationProblem extends Error {
  readonly locked: boolean;
  readonly uncertain: boolean;
  constructor(mode: Mode, message: string) {
    super(message);
    this.locked = mode === 'locked';
    this.uncertain = mode === 'uncertain';
  }
}

function validEnvelope(value: Envelope, context?: ServiceContext) {
  const id = value?.context;
  return (
    value?.contract === 'companion-v1' &&
    !!id?.instance_id &&
    !!id?.actor_sid &&
    (!context || (context.instance_id === id.instance_id && context.actor_sid === id.actor_sid))
  );
}

export async function openTraining(signal: AbortSignal, send: typeof fetch = fetch) {
  async function post<T extends Envelope>(
    action: Path,
    body: object,
    signal: AbortSignal,
    context?: ServiceContext,
    id?: string,
  ) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'X-PCMRP-Contract': 'companion-v1',
    });
    if (id) headers.set('X-PCMRP-Command-Id', id);
    const encoded = JSON.stringify(context ? { ...body, expected_context: context } : body);
    if (new TextEncoder().encode(encoded).length > 256 * 1024)
      throw new StationProblem('retry', 'Use a smaller photo. The answer must fit within 256 KB.');
    try {
      const response = await send('/training/api/' + action, {
        method: 'POST',
        headers,
        body: encoded,
        credentials: 'same-origin',
        mode: 'same-origin',
        referrerPolicy: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) {
        if (
          'station' in body &&
          body.station === 'PERSONAL' &&
          [401, 403, 404, 410].includes(response.status)
        )
          throw new StationProblem(
            'locked',
            'This course link is unavailable. Check your account or contact your trainer.',
          );
        if ([401, 403, 404, 410].includes(response.status))
          throw new StationProblem('locked', rejected);
        if (response.status === 409) {
          const reason = await response.json().catch(() => null);
          if (action === 'witness' || action === 'signoff') {
            if (reason?.error === 'skills_evidence')
              throw new StationProblem('retry', 'Check both names and sign separately.');
            throw new StationProblem(
              'locked',
              reason?.error === 'skills_self'
                ? 'Choose another trainer to record this observation.'
                : 'The target or its access changed. Open the live matrix again.',
            );
          }
          if (reason?.error === 'skills_answers' || reason?.error === 'skills_evidence')
            throw new StationProblem('retry', 'Check every answer and the required evidence.');
          if ('station' in body && body.station === 'PERSONAL')
            throw new StationProblem(
              'locked',
              'This course link changed. Open your latest link or contact your trainer.',
            );
          throw new StationProblem(
            'locked',
            reason?.error === 'lean_missing'
              ? rejected
              : 'This lesson changed or is no longer available. Scan your slip again or ask your trainer.',
          );
        }
        if (response.status === 400 || response.status === 413 || response.status === 422)
          throw new StationProblem(
            'retry',
            'Check the answers, name and photo before you try again.',
          );
        throw new Error();
      }
      if (!response.headers.get('content-type')?.startsWith('application/json')) throw new Error();
      const value = (await response.json()) as T;
      signal.throwIfAborted();
      if (!validEnvelope(value, context))
        throw new StationProblem(
          'locked',
          'The station account changed. Start again with your trainer.',
        );
      return value;
    } catch (reason) {
      signal.throwIfAborted();
      if (reason instanceof StationProblem) throw reason;
      throw new StationProblem(id ? 'uncertain' : 'retry', id ? lost : disconnected);
    }
  }
  const { context } = await post<Envelope>('session', {}, signal);
  return {
    staffManual(scope: Omit<SopStaffManualQuery, 'expected_context'>, signal: AbortSignal) {
      return post<SopStaffManual>('manual', scope, signal, context);
    },
    async witness(scope: Omit<WitnessQuery, 'expected_context'>, signal: AbortSignal) {
      const preview = await post<WitnessPreview>('witness', scope, signal, context);
      if (
        !preview.employee ||
        !preview.trainer ||
        !preview.skill ||
        !preview.name ||
        !preview.date ||
        !Array.isArray(preview.levels) ||
        preview.levels.length !== 4 ||
        !preview.levels.every((s) => typeof s === 'string' && s.trim()) ||
        !Number.isInteger(preview.target) ||
        preview.target < 1 ||
        preview.target > 4 ||
        !/^[a-f0-9]{64}$/.test(preview.visit)
      )
        throw new StationProblem('locked', rejected);
      return preview;
    },
    async witnessResult(
      request: Omit<WitnessSignoff, 'expected_context'>,
      key: string,
      signal: AbortSignal,
    ) {
      const receipt = await post<LeanReceipt>('signoff', request, signal, context, key);
      if (receipt.outcome !== 'assessed' || !receipt.reference || !/^\d+$/.test(receipt.revision))
        throw new StationProblem('uncertain', lost);
    },
    async lesson(keys: Keys, signal: AbortSignal) {
      const value = await post<StationLesson>('lesson', keys, signal, context);
      if (
        !value.assignment ||
        // A signed personal link can open an account-only assignment. A station still needs a slip.
        (keys.station !== 'PERSONAL' && value.assignment.station_pass !== true) ||
        value.assignment.cancelled ||
        value.assignment.archived ||
        !value.course?.sections ||
        value.course.sections.some((section) =>
          section.items.some((item) => item.questions?.some((q) => q.correct != null)),
        )
      )
        throw new StationProblem('locked', rejected);
      return value;
    },
    async page(query: Omit<StationPage, 'expected_context'>, signal: AbortSignal) {
      const value = await post<StationInstructions>('page', query, signal, context);
      if (value.skill_id !== query.skill_id) throw new StationProblem('locked', rejected);
      return value;
    },
    async media(query: Omit<StationIllustration, 'expected_context'>, signal: AbortSignal) {
      const value = await post<SopMediaResponse>('media', query, signal, context);
      if (
        value.sha256 !== query.sha256 ||
        !['image/png', 'image/jpeg', 'video/webm', 'video/mp4'].includes(value.mime)
      )
        throw new StationProblem('locked', rejected);
      try {
        if (typeof value.data !== 'string' || value.data.length > 11_184_812) throw new Error();
        const decoded = atob(value.data);
        if (!decoded.length || decoded.length > 8_388_608 || btoa(decoded) !== value.data)
          throw new Error();
        const bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
        const actual = await crypto.subtle.digest('SHA-256', bytes);
        if (
          Array.from(new Uint8Array(actual), (b) => b.toString(16).padStart(2, '0')).join('') !==
          query.sha256
        )
          throw new Error();
      } catch {
        throw new StationProblem('locked', rejected);
      }
      signal.throwIfAborted();
      return value;
    },
    async answer(request: Answer, command: string, signal: AbortSignal) {
      const value = await post<LeanReceipt>('answer', request, signal, context, command);
      if (
        value.reference !== 'TR/' + request.code ||
        !['assessed', 'recorded'].includes(value.outcome) ||
        value.revision !== String(BigInt(request.expected_version) + 1n)
      )
        throw new StationProblem('uncertain', lost);
      return value;
    },
  };
}
export type TrainingConnection = Awaited<ReturnType<typeof openTraining>>;
