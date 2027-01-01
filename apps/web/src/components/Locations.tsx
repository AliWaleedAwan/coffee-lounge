/**
 * Where an order is served: indoors, outdoors, the lounge (owner's request, Dec 2026). The names
 * come from Settings. A table brings its own place along; whoever takes the order may change it.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, messageOf } from '../api/client.ts';
import { useWritesAllowed } from '../connection/ConnectionBanner.tsx';
import { SelectField } from './Field.tsx';

export function useLocations(): string[] {
  const q = useQuery({
    queryKey: ['locations'],
    queryFn: ({ signal }) => api<{ items: string[] }>('/locations', { signal }),
    staleTime: 60_000,
  });
  return q.data?.items ?? [];
}

/** The choices, with the present one even if it was removed from Settings since. */
export const locationOptions = (
  names: readonly string[],
  current: string | null,
  none: string,
): { value: string; label: string }[] => [
  ...(current ? [] : [{ value: '', label: none }]),
  ...[...new Set([...(current ? [current] : []), ...names])].map((n) => ({ value: n, label: n })),
];

/** "Table 4 · Lounge"; only the name when no place is known. */
export const withLocation = (name: string, location: string | null | undefined): string =>
  location ? `${name} · ${location}` : name;

/** What an order without a table is called. */
export const typeName = (orderType: string): string =>
  orderType === 'delivery' ? 'Delivery' : orderType === 'dine_in' ? 'Dine-in' : 'Takeaway';

/** Changes where a visit is served. */
export function SessionLocation({
  sessionId,
  location,
  disabled = false,
}: {
  sessionId: string;
  location: string | null;
  disabled?: boolean;
}) {
  const names = useLocations();
  const writes = useWritesAllowed();
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (next: string) =>
      api(`/sessions/${sessionId}/location`, { method: 'PUT', body: { location: next } }),
    onSettled: () =>
      Promise.all(
        [['session', sessionId], ['bill', sessionId], ['bills'], ['floor']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  if (names.length === 0 && !location) return null;
  return (
    <div className="location-pick">
      <SelectField
        label="Location"
        value={(change.isPending ? change.variables : location) ?? ''}
        options={locationOptions(names, location, 'Choose…')}
        disabled={disabled || !writes || change.isPending}
        onChange={(next) => {
          if (next) change.mutate(next);
        }}
      />
      {change.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(change.error)}
        </div>
      ) : null}
    </div>
  );
}
