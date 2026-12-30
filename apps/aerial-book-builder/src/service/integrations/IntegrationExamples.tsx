import { useState } from 'react';
import { Search } from 'lucide-react';
import { compileSearch } from '../../lib/search';
import procedure from './procedureExamples.json';
import kanban from './kanbanExamples.json';
import skills from './skillExamples.json';

const groups = [
  {
    id: 'procedure-details',
    title: 'Procedure layout and step details',
    rule: 'Procedures supervisors can prepare a single draft or compare up to 50 different procedures with prepare_procedure_batch. Confirm or skip each draft separately. Approval happens in Procedures. The last approved release stays in use during review.',
    examples: [
      [
        'Set the title, review date and print layout',
        procedure.metadata,
        'Check the ID and current revision. Omit settings that should stay as they are.',
      ],
      [
        'Add a reason and planned time to a step',
        procedure.details,
        'Count steps from one. Check the existing fields and times. Keep protected warnings, photos and linked material in the full editor.',
      ],
    ],
  },
  {
    id: 'training-records',
    title: 'Skills records and course sections',
    rule: 'A Skills supervisor can change a training plan or record a result. Use Skills for witnessed checks. Plan dates do not grant qualifications.',
    examples: [
      [
        'Define a new skill',
        skills.item,
        'Choose a unique ID, name and site. This definition can exist before you assign it.',
      ],
      [
        'Rename a skill',
        skills.edit,
        'Read the definition first. Compare the version to avoid overwriting another supervisor’s change.',
      ],
      [
        'Update a training profile',
        skills.person,
        'Check the employee ID, site, department and clock number first. This cannot grant account access.',
      ],
      [
        'Plan a check',
        skills.schedule,
        'Use the date you expect training to take place. Verify the existing record first.',
      ],
      [
        'Record a level and expiry date',
        skills.observe,
        'Enter what the employee demonstrated and the date you witnessed it. Read the register again to confirm the recorded level.',
      ],
      [
        'Add a section to a course',
        skills.sections,
        'Keep replace_sections false to append to the current course. Confirm the revision and assignment impact before saving.',
      ],
    ],
  },
  {
    id: 'kanban-cards',
    title: 'Kanban settings and retirement',
    rule: 'Check the policy, release and active refills. Only buyers can review supplier terms. These settings do not send orders or supplier email.',
    examples: [
      [
        'Set up a new card',
        kanban.create,
        'Check the item, stock unit, quantities and locations. Confirm the current policy before you prepare the change.',
      ],
      [
        'Change lead time and link an instruction',
        kanban.edit,
        'Compare existing terms with the proposed values. Review any linked instruction before confirming.',
      ],
      [
        'Retire a card',
        kanban.archive,
        'Check the last version and complete outstanding refills first. Give a reason.',
      ],
      [
        'Restore a retired card',
        kanban.restore,
        'Read the retired version. Check the part, stock unit, labels and locations before returning the card to use.',
      ],
    ],
  },
] as const;

export function ReviewedExamples() {
  return (
    <>
      <h3>Compare a proposed change</h3>
      <p>
        Use these examples as <code>Revision</code> inputs. Call <code>prepare_revision</code>,
        compare <code>before()</code> and <code>change()</code> with a person, then pass that same
        value to <code>submit_reviewed_revision</code> only if confirmed.
      </p>
      {groups.map(({ id, title, rule, examples }) => (
        <section key={id} aria-labelledby={id}>
          <h3 id={id}>{title}</h3>
          <p>{rule}</p>
          {examples.map(([label, example, detail]) => (
            <details key={label}>
              <summary>{label}</summary>
              <p>{detail}</p>
              <pre>
                <code>{JSON.stringify(example, null, 2)}</code>
              </pre>
            </details>
          ))}
        </section>
      ))}
    </>
  );
}

type Match = { label: string; index: number };
function entries(input: HTMLElement) {
  return Array.from(input.closest('.integration-help')?.querySelectorAll('details') ?? []);
}

// Search the rendered reference, including field names inside collapsed examples.
// Results hold only labels and positions. A search never creates a connection.
export function ReferenceSearch() {
  const [results, setResults] = useState<Match[] | null>(null);
  const [query, setQuery] = useState('');
  const find = (input: HTMLInputElement) => {
    const value = input.value;
    setQuery(value);
    if (!value.trim()) return setResults(null);
    const match = compileSearch(value);
    setResults(
      entries(input).flatMap((detail, index) => {
        const label = detail.querySelector('summary')?.textContent?.trim();
        return label && match(label, detail.textContent) ? [{ label, index }] : [];
      }),
    );
  };
  return (
    <div className="integration-search">
      <label>
        <Search aria-hidden size={18} />
        <input
          type="search"
          aria-label="Find a method or example"
          placeholder="Find a method or example"
          maxLength={160}
          value={query}
          onChange={(event) => find(event.currentTarget)}
        />
      </label>
      {results !== null && (
        <>
          <p role="status">
            {results.length
              ? results.length === 1
                ? '1 match'
                : results.length + ' matches'
              : 'No matches. Try a method, field name or example ID.'}
          </p>
          {results.length > 0 && (
            <ul aria-label="Matching examples">
              {results.map(({ label, index }) => (
                <li key={index}>
                  <button
                    type="button"
                    onClick={(event) => {
                      const detail = entries(event.currentTarget)[index];
                      if (!detail) return;
                      detail.open = true;
                      detail.querySelector('summary')?.focus({ preventScroll: true });
                      detail.scrollIntoView({ block: 'start' });
                    }}
                  >
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
