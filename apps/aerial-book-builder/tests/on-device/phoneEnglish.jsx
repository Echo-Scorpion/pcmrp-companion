import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CaptureTools } from '../../src/capture/CaptureTools';
import { DictateInstruction } from '../../src/service/procedureMediaStudio/DictateInstruction';
import { Demonstration } from '../../src/procedureMobile/Video';
import { newProcedure } from '../../src/service/procedureWork';
import '../../src/capture/capture.css';
import '../../src/procedureMobile/mobile.css';

// Detached callers. Never provide an account, pairing ticket, or a service writer.
function Practice() {
  const [step, setStep] = useState('Existing step.');
  const [paired, transfer] = useState('');
  const [video, open] = useState(false);
  const [draft] = useState(() => newProcedure({}));
  const [saved, write] = useState('');
  if (video || saved)
    return (
      <div data-testid="video" className="mobile-draft">
        {video && (
          <Demonstration
            draft={draft}
            masked={false}
            back={() => open(false)}
            apply={(content, _at, files) => {
              write(
                JSON.stringify({
                  words: content.steps.map((s) => s.instruction),
                  media: files.map((f) => f.file.type),
                }),
              );
              open(false);
            }}
          />
        )}
        <output data-testid="saved">{saved}</output>
      </div>
    );
  return (
    <main>
      <section data-testid="author">
        <DictateInstruction handheld language="en" value={step} change={setStep} />
        <output>{step}</output>
      </section>
      <section data-testid="paired">
        <CaptureTools
          language="en"
          spaces={0}
          canDictate
          onWords={transfer}
          onFiles={() => {
            throw Error('Unexpected file transfer');
          }}
          warn={() => {
            throw Error('Unexpected paired warning');
          }}
        />
        <output>{paired}</output>
      </section>
      <button onClick={() => open(true)}>Test video</button>
    </main>
  );
}
createRoot(document.querySelector('main')).render(<Practice />);
