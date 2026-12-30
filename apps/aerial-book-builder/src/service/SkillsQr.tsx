import { LeanQr } from './LeanShared';
import { useUiLanguage, useUiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';

type Label = { matrix: string } | { slip: string } | { employee: string } | { live: true };

// Only the image's accessible name follows the viewer. Printed words and
// codes belong to the approved sheet, even when another employee prints it.
export function SkillsQr(props: { grid: string[] } & Label) {
  const t = useUiText();
  const image = { grid: props.grid, language: useUiLanguage() };
  if ('matrix' in props)
    return <LeanQr {...image} label={t('Skills matrix') + ' MATRIX/' + props.matrix} />;
  if ('slip' in props)
    return <LeanQr {...image} label={t('Training slip') + ' TR/' + props.slip} />;
  if ('employee' in props)
    return (
      <LeanQr
        {...image}
        label={formatUi(t('Private training pass for {employee}'), { employee: props.employee })}
      />
    );
  return <LeanQr {...image} label={t('Live matrix QR code')} />;
}
