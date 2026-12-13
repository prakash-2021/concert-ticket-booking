import { formatDateTime, formatPrice } from '../format';
import type { Booking } from '../types';

export function MyBookings({ bookings }: { bookings: Booking[] }) {
  return (
    <section className="panel">
      <h2>Your bookings</h2>

      {bookings.length === 0 ? (
        <p className="muted">No bookings yet.</p>
      ) : (
        <table className="bookings-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Tickets</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {bookings.map((booking) => (
              <tr key={booking.id}>
                <td>{formatDateTime(booking.createdAt)}</td>
                <td>
                  {booking.items.map((item) => `${item.quantity} × ${item.tierName}`).join(', ')}
                </td>
                <td>{formatPrice(booking.totalCents)}</td>
                <td>
                  <span className={`status status--${booking.status}`}>{booking.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
