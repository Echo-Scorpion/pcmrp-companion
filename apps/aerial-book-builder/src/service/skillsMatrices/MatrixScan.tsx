import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { StationScan } from '../stationScan';
import { matrixIdFromScan } from '../stationScan/codes';

export function MatrixScan({ open }: { open: (id: string) => void }) {
  const t = useUiText();
  const [value, type] = useState('');
  const code = value.trim();
  const id = matrixIdFromScan(code.includes('/') ? code : 'MATRIX/' + code);
  return (
    <form
      className="lean-toolbar"
      onSubmit={(event) => {
        event.preventDefault();
        if (id) open(id);
      }}
    >
      <label>
        {t('Scan or type a matrix code')}
        <input
          value={value}
          placeholder="MATRIX/…"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!code && !id}
          onChange={(event) => type(event.target.value)}
        />
      </label>
      <StationScan target="matrix" onCode={type} />
      <button type="submit" disabled={!id}>
        {t('Open matrix')}
      </button>
      {code && !id && <span role="alert">{t('Use the code under the matrix QR.')}</span>}
    </form>
  );
}
