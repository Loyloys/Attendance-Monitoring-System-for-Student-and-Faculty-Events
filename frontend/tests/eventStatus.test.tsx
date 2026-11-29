// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import EventStatusControl from '../src/components/admin/EventStatusControl';
import { eventStatusLabel } from '../src/utils/eventLabels';

const classes = { inputClassName: '', labelClassName: '' };

describe('event status controls and labels', () => {
  it('does not render a status control when creating an event', () => {
    render(
      <EventStatusControl
        {...classes}
        isEditing={false}
        value="published"
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole('combobox', { name: 'Event status' })).toBeNull();
  });

  it('offers only stored published/cancelled values while editing', () => {
    const onChange = vi.fn();
    render(
      <EventStatusControl
        {...classes}
        isEditing
        value="published"
        onChange={onChange}
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Event status' }) as HTMLSelectElement;
    expect(Array.from(select.options).map(option => [option.value, option.textContent])).toEqual([
      ['published', 'Published'],
      ['cancelled', 'Cancelled'],
    ]);

    fireEvent.change(select, { target: { value: 'cancelled' } });
    expect(onChange).toHaveBeenCalledWith('cancelled');
  });

  it('shows the derived event status wording without changing internal states', () => {
    expect(eventStatusLabel('upcoming')).toBe('Approved');
    expect(eventStatusLabel('ongoing')).toBe('Ongoing');
    expect(eventStatusLabel('completed')).toBe('Completed');
    expect(eventStatusLabel('cancelled')).toBe('Cancelled');
  });
});
