// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AttendanceHistory from '../src/components/event/AttendanceHistory';
import type { PersonalAttendanceData } from '../src/types/eventAttendance';

const data: PersonalAttendanceData = {
  summary: { present: 0, late: 0, absent: 1, attendancePercentage: 0 },
  records: [{
    id: 1,
    eventId: 'event-1',
    eventName: 'Sample event',
    eventDate: '2026-11-28T08:00:00.000Z',
    status: 'absent',
    method: 'qr',
    recordedAt: '2026-11-28T08:00:00.000Z',
  }],
};

describe('AttendanceHistory status colors', () => {
  afterEach(cleanup);

  it('hides the Absent summary card but keeps absent history records visible', () => {
    render(<AttendanceHistory data={data} onDownload={vi.fn()} />);

    expect(screen.queryByText('Absent')).not.toBeInTheDocument();
    expect(screen.getByText('absent')).toBeInTheDocument();
  });

  it('keeps absent status readable in dark mode', () => {
    render(<AttendanceHistory data={data} onDownload={vi.fn()} />);

    const status = screen.getByText('absent').closest('span');
    expect(status).toHaveClass('dark:bg-rose-950', 'dark:text-rose-200', 'dark:border-rose-800');
  });
});
