import { record } from '../lib/remoteProtocol';

export function readCapacityOccupied(error: unknown, status?: number): boolean {
  if (status === undefined) return error === 'Native service capacity occupied';
  return (
    status === 503 && record(error) && error.error === 'capacity' && Object.keys(error).length === 1
  );
}
