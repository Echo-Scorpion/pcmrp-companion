import { ControlledWorkspace } from './ControlledWorkspace';
import type { ControlledPageProps } from './controlledClient';

export default function DynamicForms(props: ControlledPageProps) {
  return <ControlledWorkspace {...props} system="forms" />;
}
