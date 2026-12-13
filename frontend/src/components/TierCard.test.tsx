import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { tiers } from '../test/fixtures';
import { TierCard } from './TierCard';

const [vip, , ga] = tiers;

describe('TierCard', () => {
  it('shows price and tickets left', () => {
    render(<TierCard tier={vip} quantity={0} onChange={() => {}} />);
    expect(screen.getByText('$100.00')).toBeTruthy();
    expect(screen.getByText('3 of 100 left')).toBeTruthy();
  });

  it('changes quantity with the + and - buttons', async () => {
    const onChange = vi.fn();
    render(<TierCard tier={vip} quantity={1} onChange={onChange} />);

    await userEvent.click(screen.getByLabelText('Add one VIP ticket'));
    await userEvent.click(screen.getByLabelText('Remove one VIP ticket'));

    expect(onChange).toHaveBeenNthCalledWith(1, 2);
    expect(onChange).toHaveBeenNthCalledWith(2, 0);
  });

  it('does not let you pick more tickets than are left', () => {
    render(<TierCard tier={vip} quantity={3} onChange={() => {}} />);
    expect(screen.getByLabelText<HTMLButtonElement>('Add one VIP ticket').disabled).toBe(true);
  });

  it('marks a sold-out tier', () => {
    render(<TierCard tier={ga} quantity={0} onChange={() => {}} />);
    expect(screen.getByText('Sold out')).toBeTruthy();
    expect(screen.getByLabelText<HTMLButtonElement>('Add one General Admission ticket').disabled).toBe(true);
  });
});
