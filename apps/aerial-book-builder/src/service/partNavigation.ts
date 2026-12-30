import { createContext } from 'react';

export const InventoryPartNavigation = createContext<((partNumber: string) => void) | null>(null);
