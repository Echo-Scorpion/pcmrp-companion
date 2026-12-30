import { sidecarCall } from '../hooks/useSidecar';
import type { InventoryResponse } from './generated/types.gen';

export type SupplierOption = {
  supplier_id: string;
  name: string;
  vendor_part_number: string | null;
  selectable: boolean;
  review_reason: string | null;
  source_status: string | null;
  payment_terms: string | null;
  currency: string | null;
  price_breaks: {
    minimum_stock: string | null;
    minimum_purchase: string;
    price_per_stock_unit: string;
  }[];
  lead_time_days: string | null;
  price_date: string | null;
  ship_to_address: string | null;
};

export type SupplierTerms = {
  status: 'available' | 'no_match';
  partno: string;
  captured_at: string;
  stale: boolean;
  stock_unit: string | null;
  purchase_unit: string | null;
  stock_per_purchase_unit: string | null;
  pack_size_stock: string | null;
  options: SupplierOption[];
};

export async function readPurchasingSuppliers(
  partNumber: string,
  view: Pick<InventoryResponse, 'context' | 'role'>,
  signal: AbortSignal,
  onAccessLost: () => void,
): Promise<SupplierTerms | null> {
  // Let superseded selections and immediately unmounted panels cancel before IPC.
  await Promise.resolve();
  signal.throwIfAborted();
  const partno = partNumber.trim().toUpperCase();
  if (!partno || partno.length > 256) return null;
  try {
    const detail = await sidecarCall<SupplierTerms | null>('service.purchasing.suppliers', {
      partno,
      context: view.context,
      role: view.role,
    });
    signal.throwIfAborted();
    if (detail && detail.partno !== partno)
      throw new Error('The supplier lookup returned a different part.');
    return detail;
  } catch (error) {
    signal.throwIfAborted();
    if (String(error).includes('Supplier lookup access changed')) onAccessLost();
    throw error instanceof Error ? error : new Error(String(error));
  }
}
