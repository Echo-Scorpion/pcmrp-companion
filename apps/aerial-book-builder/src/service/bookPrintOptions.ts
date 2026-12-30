import type { PrintGroupRequest } from './individualPrintProtocol';

const finishing: Record<PrintGroupRequest['staple'], string> = {
  None: 'No staples',
  StapleTopLeft: 'Staple grouped sections',
  StapleTopRight: 'Staple at top right',
  StapleDualLeft: 'Two staples on the left',
  StapleDualTop: 'Two staples at the top',
};

export function bookPrintOptions({ copies, staple }: Pick<PrintGroupRequest, 'copies' | 'staple'>) {
  return `${copies} ${copies === 1 ? 'copy' : 'copies'} · ${finishing[staple]}`;
}
