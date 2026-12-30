import { useUiText } from './interfaceLanguage';
import type { ReleasedCard } from './kanbanClient';
import { printNames } from './kanbanCards';

export function BinStatus({ row }: { row: ReleasedCard }) {
  const t = useUiText();
  const { card, first_bin_status: first, second_bin_status: second } = row;
  if (card.retired || !first) return null;
  return (
    <small className="kb-bin-status">
      <span>
        {card.bin} · {t(printNames[first])}
      </span>
      {card.second_bin && second && (
        <span>
          {card.second_bin} · {t(printNames[second])}
        </span>
      )}
    </small>
  );
}
