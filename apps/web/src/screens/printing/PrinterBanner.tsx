/**
 * The red printer banner (PRINTING_HARDWARE.md §6): one printer serves kitchen tickets
 * and receipts, so paper-out stops both. Shown on every staff device; staff who can
 * reprint get a link to the jobs screen to retry or answer "Did it print?".
 */
import { Link } from 'react-router';
import { CloseButton, useDismissed } from '../../connection/Dismiss.tsx';
import { usePrinterStatus } from './printing-api.ts';

export function PrinterBanner({
  canSee,
  canFix,
  canSetUp,
}: {
  canSee: boolean;
  canFix: boolean;
  canSetUp: boolean;
}) {
  const status = usePrinterStatus(canSee);
  const [isDismissed, dismiss] = useDismissed();
  if (!status.data) return null;
  const keyOf = (p: { id: string; state: string; uncertain: number; lastError?: string | null }) =>
    `printer:${p.id}:${p.state}:${String(p.uncertain)}:${p.lastError ?? ''}`;
  const troubled = status.data.printers.filter(
    (p) => (p.state !== 'ok' || p.uncertain > 0) && !isDismissed(keyOf(p)),
  );
  return (
    <>
      {troubled.map((p) => (
        <div
          key={p.id}
          role="alert"
          className={p.state === 'ok' ? 'banner banner-warning' : 'banner banner-danger'}
        >
          {p.state === 'ok' ? (
            <>
              Printer “{p.name}”: {p.uncertain} {p.uncertain === 1 ? 'job' : 'jobs'} may not have
              printed.{' '}
            </>
          ) : (
            <>
              Printer “{p.name}”{' '}
              {p.state === 'needs_attention' ? 'needs attention' : 'is not printing'}
              {p.lastError ? `: ${p.lastError}` : ''}. {p.openJobs}{' '}
              {p.openJobs === 1 ? 'job is' : 'jobs are'} waiting; kitchen tickets are on the Pickup
              screen meanwhile.{' '}
            </>
          )}
          {canFix ? (
            <Link to="/print-jobs">Open print jobs</Link>
          ) : (
            'Tell a manager or the cashier.'
          )}
          <CloseButton
            onClose={() => {
              dismiss(
                keyOf(p),
                `Printer “${p.name}” ${p.state === 'ok' ? 'may have missed jobs' : 'is not printing'}`,
                canFix ? '/print-jobs' : null,
              );
            }}
          />
        </div>
      ))}
      {status.data.kitchenPrinterMissing && canSetUp && !isDismissed('printer:kitchen-missing') ? (
        <div role="status" className="banner banner-warning">
          No printer is set for kitchen tickets. <Link to="/hardware">Set one up</Link>
          <CloseButton
            onClose={() => {
              dismiss(
                'printer:kitchen-missing',
                'No printer is set for kitchen tickets',
                '/hardware',
              );
            }}
          />
        </div>
      ) : null}
    </>
  );
}
