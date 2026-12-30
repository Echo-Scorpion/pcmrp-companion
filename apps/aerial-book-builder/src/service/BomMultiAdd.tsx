import { InventoryLookup } from './InventoryPicker';
import type { BomSearchOwner, PickedPart } from './bomPartSearch';

export default function BomMultiAdd({
  owner,
  onAccessLost,
  parent,
  onAdd,
  onClose,
}: {
  owner: BomSearchOwner;
  onAccessLost: () => void;
  parent: string;
  label: string;
  onAdd: (parts: PickedPart[]) => void;
  onClose: () => void;
}) {
  return (
    <InventoryLookup
      owner={owner}
      onAccessLost={onAccessLost}
      onClose={onClose}
      multiple={{ excluded: parent, onAdd }}
    />
  );
}
