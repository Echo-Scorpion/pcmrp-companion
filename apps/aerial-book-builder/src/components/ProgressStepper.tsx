import { Check, AlertCircle } from 'lucide-react';
import { Loading } from './Loading';

export type StepStatus = 'pending' | 'active' | 'completed' | 'error';

export interface StepDef {
  label: string;
  status: StepStatus;
  /** Optional detail text shown below the label when active */
  detail?: string;
}

interface ProgressStepperProps {
  steps: StepDef[];
  /** Horizontal layout (default: vertical) */
  horizontal?: boolean;
}

/**
 * ProgressStepper — shows a multi-step progress indicator.
 *
 * Event API contract (stable — E8-S2 depends on this):
 * - Steps are an array of StepDef with status "pending" | "active" | "completed" | "error"
 * - Exactly one step should be "active" at a time
 * - Steps progress left to right (or top to bottom)
 * - Backend should emit step changes within 100ms of step completion
 */
export function ProgressStepper({ steps, horizontal = false }: ProgressStepperProps) {
  if (horizontal) {
    return <HorizontalStepper steps={steps} />;
  }

  return (
    <div className="flex flex-col gap-0.5 py-2" role="progressbar" aria-label="Step progress">
      {steps.map((step, i) => (
        <div key={step.label} className="flex items-start gap-3">
          <div className="flex flex-col items-center">
            <StepIcon status={step.status} index={i} />
            {i < steps.length - 1 && (
              <div
                className={`w-px h-4 ${
                  step.status === 'completed' ? 'bg-success' : 'bg-surface-3'
                }`}
              />
            )}
          </div>
          <div className="flex flex-col min-w-0 -mt-0.5">
            <span
              className={`text-sm ${
                step.status === 'active'
                  ? 'text-sky font-medium'
                  : step.status === 'completed'
                    ? 'text-success'
                    : step.status === 'error'
                      ? 'text-error'
                      : 'text-steel'
              }`}
            >
              {step.label}
            </span>
            {step.status === 'active' && step.detail && (
              <span className="text-xs text-off mt-0.5">{step.detail}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function HorizontalStepper({ steps }: { steps: StepDef[] }) {
  return (
    <div className="flex items-center gap-1 py-2" role="progressbar" aria-label="Step progress">
      {steps.map((step, i) => (
        <div key={step.label} className="flex items-center">
          <div className="flex items-center gap-2">
            <StepIcon status={step.status} index={i} />
            <span
              className={`text-xs whitespace-nowrap ${
                step.status === 'active'
                  ? 'text-sky font-medium'
                  : step.status === 'completed'
                    ? 'text-success'
                    : step.status === 'error'
                      ? 'text-error'
                      : 'text-steel'
              }`}
            >
              {step.label}
            </span>
          </div>
          {i < steps.length - 1 && (
            <div
              className={`w-6 h-px mx-2 ${
                step.status === 'completed' ? 'bg-success' : 'bg-surface-3'
              }`}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function StepIcon({ status, index }: { status: StepStatus; index: number }) {
  if (status === 'completed') {
    return (
      <div className="w-5 h-5 rounded-full bg-success/20 flex items-center justify-center shrink-0">
        <Check size={12} className="text-success" />
      </div>
    );
  }
  if (status === 'active') {
    return (
      <div className="w-5 h-5 rounded-full bg-sky/20 flex items-center justify-center shrink-0">
        <Loading size="sm" iconClassName="text-sky" />
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="w-5 h-5 rounded-full bg-error/20 flex items-center justify-center shrink-0">
        <AlertCircle size={12} className="text-error" />
      </div>
    );
  }
  // pending
  return (
    <div className="w-5 h-5 rounded-full border border-surface-4 bg-surface-2 flex items-center justify-center shrink-0">
      <span className="text-[10px] text-off font-medium">{index + 1}</span>
    </div>
  );
}
