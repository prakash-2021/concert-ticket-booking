import { useEffect, useState } from 'react';
import { fetchAvailableTickets, type AvailableTicketsPage } from '../api';

const PAGE_SIZE = 100;
const MAX_LIMIT = 1000;

interface Props {
  tierCode: string;
  /** Changes whenever availability is refreshed, so the list reloads with it. */
  availableCount: number;
}

export function AvailableTickets({ tierCode, availableCount }: Props) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [page, setPage] = useState<AvailableTicketsPage | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAvailableTickets(tierCode, limit)
      .then((result) => {
        if (cancelled) return;
        setPage(result);
        setError(false);
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [tierCode, limit, availableCount]);

  if (error) return <p className="available-tickets__note">Could not load tickets.</p>;
  if (!page) return <p className="available-tickets__note">Loading tickets…</p>;
  if (page.total === 0) return <p className="available-tickets__note">No tickets left in this tier.</p>;

  return (
    <div className="available-tickets">
      <p className="available-tickets__note">
        Showing {page.tickets.length} of {page.total} available tickets. Tickets are assigned in
        order when you book.
      </p>
      <ul className="available-tickets__list">
        {page.tickets.map((ticket) => (
          <li key={ticket.id} className="chip chip--ticket">
            {ticket.label}
          </li>
        ))}
      </ul>
      {page.tickets.length < page.total && limit < MAX_LIMIT && (
        <button
          type="button"
          className="button-link"
          onClick={() => setLimit(Math.min(limit + PAGE_SIZE, MAX_LIMIT))}
        >
          Show more
        </button>
      )}
    </div>
  );
}
