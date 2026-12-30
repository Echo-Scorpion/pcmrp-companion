import { useUiText } from '../interfaceLanguage';
import { LeanHeading, LeanLoading, LeanPrint, LeanQr } from '../LeanShared';
import { useLeanData } from '../leanHooks';
import type { LeanOwner } from '../leanClient';
import { readLabel, requestLabel, type Location } from './libraryClient';

export default function FolderLabel({
  owner,
  location,
  close,
}: {
  owner: LeanOwner;
  location: Location;
  close: () => void;
}) {
  const t = useUiText();
  const view = useLeanData(owner, readLabel, location);
  const isRequest = location.code === requestLabel.code;
  const paper = view.data && (
    <div className="pl-label" data-fit>
      <span>UTEM · {isRequest ? t('Procedure requests') : t('Approved procedures')}</span>
      <strong>
        {isRequest ? t('Request an instruction') : (location.display ?? location.name)}
      </strong>
      <LeanQr grid={view.data} label={location.code} />
      <code>{location.code}</code>
      <p>{t('Scan in Companion under Procedures.')}</p>
    </div>
  );
  async function verify(signal: AbortSignal) {
    const current = await readLabel(owner, location, signal);
    if (current.join() !== view.data?.join())
      throw new Error(t('The label changed. Open the preview again.'));
  }
  return (
    <>
      <LeanHeading title={isRequest ? t('Request label') : t('Folder label')} back={close} />
      <div className="lean-body lean-stack">
        {!paper ? (
          <LeanLoading {...view} />
        ) : (
          <>
            <div className="lean-line">
              <p>
                {isRequest
                  ? t('Opens a form to ask for a missing instruction. Check it before sending.')
                  : t(
                      'Opens all approved instructions in this folder and its subfolders. Search and tag filters do not apply.',
                    )}
              </p>
              <LeanPrint owner={owner} verify={verify}>
                {paper}
              </LeanPrint>
            </div>
            <div className="pl-sheet">{paper}</div>
            <small>
              {t('The code needs a Companion sign-in and access to Procedures.')}
              {!isRequest && ' ' + t('Replace the label if the folder moves or changes its name.')}
            </small>
          </>
        )}
      </div>
    </>
  );
}
