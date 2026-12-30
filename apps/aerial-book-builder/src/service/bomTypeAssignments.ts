import { createContext, useContext } from 'react';

type Assignment = {
  confirmed: ReadonlyMap<string, string>;
  edit?: (part: string) => void;
};

export const AssignmentContext = createContext<Assignment>({ confirmed: new Map() });

export function useBomTypeAssignments() {
  return useContext(AssignmentContext).confirmed;
}
