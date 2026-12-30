import { UiFailure } from '../interfaceLanguage/issue';
import { mark, ticket } from '../../station/keys';
import type { StationStatus } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { training, type SkillsSlip } from '../skillsClient';

export type Shown = {
  subject: string;
  version: string;
  key: string;
  grid: string[];
  expires: string;
};
export type Action = 'issue' | 'replace' | 'revoke';
const changed = 'This pass changed. Refresh before making a new one.';
const verifyFailed = 'The service did not confirm this pass. Check its status before replacing it.';

export function eligibleForIssue(item: StationStatus, action: Action) {
  if (item.personal_unavailable && action !== 'revoke') return false;
  return action === 'issue' ? !item.active : item.active;
}

export function pickStatus(items: StationStatus[], subject: string) {
  const found = items.filter((item) => item.subject === subject);
  if (found.length !== 1 || !/^(0|[1-9]\d*)$/.test(found[0].version)) throw new UiFailure(changed);
  return found[0];
}

export function available(shown: Shown, item: StationStatus, now = Date.now()) {
  return (
    item.subject === shown.subject &&
    item.active &&
    item.version === shown.version &&
    item.expires_at === shown.expires &&
    Date.parse(shown.expires) > now
  );
}

export async function changeOne(
  owner: LeanOwner,
  status: StationStatus,
  action: Action,
  signal: AbortSignal,
) {
  const { subject, version } = status;
  if (!eligibleForIssue(status, action)) throw new UiFailure(changed);
  let preview: Shown | undefined;
  let fingerprint: string | null = null;
  if (action !== 'revoke') {
    const kind =
      subject === 'STATION' ? 'DESK' : subject.startsWith('PERSONAL/') ? 'PERSONAL' : 'LEARN';
    const data = await training.passes(owner, { subjects: [subject], prepare: true }, signal);
    const prepared = pickStatus(data.items, subject);
    const key = prepared.candidate;
    if (prepared.version !== version || !eligibleForIssue(prepared, action))
      throw new UiFailure(changed);
    if (!key || ticket(key, kind) !== key || !prepared.qr) throw new UiFailure(verifyFailed);
    await verifyPrintedCode(kind + '/' + key, prepared.qr);
    fingerprint = await mark(key);
    preview = {
      subject,
      version: String(BigInt(version) + 1n),
      key,
      grid: prepared.qr,
      expires: '',
    };
  }
  signal.throwIfAborted();
  const receipt = await training.pass(
    owner,
    { subject, expected_version: version, fingerprint },
    signal,
  );
  signal.throwIfAborted();
  const current = pickStatus(
    (await training.passes(owner, { subjects: [subject] }, signal)).items,
    subject,
  );
  if (
    receipt.revision !== current.version ||
    current.version !== String(BigInt(version) + 1n) ||
    receipt.reference !== subject
  )
    throw new UiFailure(changed);
  if (preview) {
    preview.expires = current.expires_at ?? '';
    if (!available(preview, current)) throw new UiFailure(verifyFailed);
  } else if (current.active || current.expires_at != null) throw new UiFailure(verifyFailed);
  return { status: current, shown: preview };
}

export async function verifyBatch(
  owner: LeanOwner,
  slips: SkillsSlip[],
  shown: Shown[],
  signal: AbortSignal,
) {
  if (
    !slips.length ||
    !shown.length ||
    shown.length !== slips.length ||
    shown.some((s) => s.subject === 'STATION' || s.subject.startsWith('PERSONAL/'))
  )
    throw new UiFailure(changed);
  const subjects = shown.map((s) => s.subject);
  if (new Set(subjects).size !== subjects.length) throw new UiFailure(changed);
  const saved = await training.slips(owner, { codes: subjects }, signal);
  for (const slip of slips) {
    const match = saved.slips.find((s) => s.assignment.code === slip.assignment.code);
    if (
      !slip.assignment.station_pass ||
      !subjects.includes(slip.assignment.code) ||
      JSON.stringify(slip) !== JSON.stringify(match)
    )
      throw new UiFailure('An assignment changed. Refresh your training slips.');
  }
  for (const item of shown) await verifyPrintedCode('LEARN/' + item.key, item.grid);
  signal.throwIfAborted();
  const data = await training.passes(owner, { subjects }, signal);
  if (shown.some((s) => !available(s, pickStatus(data.items, s.subject))))
    throw new UiFailure(changed);
}
