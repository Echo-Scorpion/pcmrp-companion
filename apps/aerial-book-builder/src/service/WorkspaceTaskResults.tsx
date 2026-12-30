import { useUiText, type UiText } from './interfaceLanguage';
import { useId } from 'react';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import { workflowLabels, type Workflow } from './workspacePages';
import { queueLabels } from './workspaceShortcuts';
import { taskExamples, type TaskSearch, type WorkspaceTask } from './workspaceTasks';

export function WorkspaceTaskExamples({
  search,
  onChoose,
  arrowTargets,
}: {
  search: TaskSearch;
  onChoose: (example: string) => void;
  arrowTargets?: boolean;
}) {
  const t = useUiText();
  const examples = taskExamples
    .map(t)
    .filter((example) => search.find(example).length)
    .slice(0, 3);
  if (!examples.length) return null;
  return (
    <div className="quick-examples" aria-label={t('Search examples')} role="group">
      <span>{t('Try')}</span>
      {examples.map((example) => (
        <button
          type="button"
          key={example}
          data-quick-target={arrowTargets || undefined}
          onClick={() => onChoose(example)}
        >
          {example}
        </button>
      ))}
    </div>
  );
}

const settingsLabels = {
  printing: 'Printing',
  navigation: 'Navigation',
  types: 'Part types',
} as const;

function labelFor({ page, section, queue }: WorkspaceTask, t: UiText) {
  if (section) return t('Settings') + ' · ' + t(settingsLabels[section]);
  return t(queue ? queueLabels[queue] : workflowLabels[page]);
}

// Each page and its instructions are separate keyboard targets. Arrows move
// between destinations. Tab visits the guide next to the selected destination.
export function WorkspaceTaskResults({
  tasks,
  current,
  onOpen,
  onHelp,
  onIntent,
}: {
  tasks: WorkspaceTask[];
  current: Workflow;
  onOpen: (task: WorkspaceTask) => void;
  onHelp: (query: string) => void;
  onIntent?: (page: Workflow | null) => void;
}) {
  const t = useUiText();
  const id = useId();
  return (
    <div className="workspace-tasks" role="group" aria-label={t('Task results')}>
      <span className="sr-only" role="status">
        {tasks.length} {tasks.length === 1 ? t('page found.') : t('pages found.')}{' '}
        {labelFor(tasks[0], t)} {t('first.')}
      </span>
      {tasks.map((task, index) => {
        const { page, section, queue } = task;
        const label = labelFor(task, t);
        const hint = id + '-' + page;
        return (
          <div className="workspace-task" key={page} data-quick-row>
            <button
              type="button"
              className="workspace-task-open"
              data-quick-target
              aria-label={label}
              aria-describedby={hint}
              aria-current={current === page && !section && !queue ? 'page' : undefined}
              onFocus={() => onIntent?.(page)}
              onBlur={() => onIntent?.(null)}
              onMouseEnter={() => onIntent?.(page)}
              onMouseLeave={() => onIntent?.(null)}
              onClick={() => onOpen(task)}
            >
              <span>
                <strong>
                  {label}
                  {index === 0 && (
                    <kbd className="workspace-open-key" aria-hidden>
                      {t('Enter')}
                    </kbd>
                  )}
                </strong>
                <span id={hint}>{t(task.hint)}</span>
              </span>
              <ArrowUpRight size={16} aria-hidden />
            </button>
            <button
              type="button"
              className="workspace-task-guide"
              aria-label={t('Find steps for') + ' ' + label}
              aria-haspopup="dialog"
              onClick={() => onHelp(task.guide)}
            >
              <BookOpen size={15} aria-hidden /> {t('Find steps')}
            </button>
          </div>
        );
      })}
    </div>
  );
}
