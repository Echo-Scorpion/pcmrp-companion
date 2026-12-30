import { createRoot } from 'react-dom/client';
import { CaptureApp } from '../src/capture/App';
import { deviceLocale, languageDirection } from '../src/localization/locales';
import { uiText } from '../src/service/interfaceLanguage';
import { pairingTicket, witnessTicket } from '../src/capture/requests';
import '../src/capture/capture.css';

// Remove the fragment before any fetch. Never retain a ticket in history or a storage API.
function start() {
  const staff = !location.search && location.pathname === '/capture/';
  const cards = staff && location.hash === '#kanban';
  const author = staff && location.hash === '#procedure';
  const witnessLink = staff && location.hash.startsWith('#witness=');
  const witness = witnessLink && witnessTicket(location.hash);
  const ticket = location.search ? null : pairingTicket(location.hash);
  history.replaceState(null, '', '/capture/');
  const root = createRoot(document.getElementById('root')!);
  function unavailable(area: 'Skills' | 'Kanban' | 'Procedures') {
    const language = deviceLocale(navigator.language);
    const t = uiText(language);
    document.documentElement.lang = language;
    document.documentElement.dir = languageDirection(language);
    document.title = 'UTEM · ' + t(area);
    root.render(
      <main>
        <section className="entry result" role="status">
          <h1>{t(area)}</h1>
          <p>
            {area === 'Skills'
              ? t('This phone link is unavailable. Reopen the draft or make a new code.')
              : t('Check your connection and try again.')}
          </p>
        </section>
      </main>,
    );
  }
  if (witnessLink && !witness) unavailable('Skills');
  else if (witness) {
    document.title = 'UTEM · Skills';
    void import('../src/skillsWitness/App').then(
      ({ WitnessApp }) => root.render(<WitnessApp ticket={witness} />),
      () => unavailable('Skills'),
    );
  } else if (author) {
    document.title = 'UTEM · Procedures';
    void import('../src/procedureMobile/App').then(
      ({ ProcedureApp }) => root.render(<ProcedureApp />),
      () => unavailable('Procedures'),
    );
  } else if (cards) {
    document.title = 'UTEM · Kanban';
    void import('../src/kanbanPhone/App').then(
      ({ KanbanApp }) => root.render(<KanbanApp />),
      () => unavailable('Kanban'),
    );
  } else root.render(<CaptureApp ticket={ticket} />);
}
start();
