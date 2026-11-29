// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminState } from '../src/data/adminStore';
import { AttendanceSection, ReportsSection } from '../src/pages/admin/Workspace';

vi.mock('../src/data/eventApi', () => ({
  eventApi: {
    googleDriveStatus: vi.fn(),
    saveAttendanceReportToDrive: vi.fn(),
    logAttendanceReportExport: vi.fn(),
  },
}));

import { eventApi } from '../src/data/eventApi';

const mockGoogleDriveStatus = eventApi.googleDriveStatus as ReturnType<typeof vi.fn>;
const mockSaveAttendanceReportToDrive = eventApi.saveAttendanceReportToDrive as ReturnType<typeof vi.fn>;
const mockLogAttendanceReportExport = eventApi.logAttendanceReportExport as ReturnType<typeof vi.fn>;

const emptyState: AdminState = {
  version: 1,
  users: [],
  events: [],
  attendance: [],
  forms: [],
  responses: [],
  feedback: [],
  revokedIdentifiers: [],
};

const reportState: AdminState = {
  ...emptyState,
  users: [
    { id: 'student-1', revision: 0, profileRevision: 0, username: 'hanna', name: 'Hanna Badana', email: 'hanna@example.test', contact: '', role: 'Student', department: 'IT', status: 'Active', approvalStatus: 'approved', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'student-2', revision: 0, profileRevision: 0, username: 'ben', name: 'Ben Cruz', email: 'ben@example.test', contact: '', role: 'Student', department: 'IT', status: 'Active', approvalStatus: 'approved', createdAt: '2026-01-01T00:00:00.000Z' },
  ],
  events: [
    { id: 'event-winter-id', revision: 0, name: 'Winter Fair', description: '', date: '2026-02-01', start: '10:00', end: '11:00', venue: 'Hall', organizer: 'Admin', origin: 'Admin', audience: 'All', department: 'IT', method: 'QR Code', identifierRange: '', cutoff: '10:15', status: 'Completed', registrationRequired: false, registrationDeadline: null, requiredForAttendance: true, createdAt: null, calendar_url: null, calendar_link_reason: null },
    { id: 'event-autumn-id', revision: 0, name: 'Autumn Forum', description: '', date: '2026-02-02', start: '10:00', end: '11:00', venue: 'Hall', organizer: 'Admin', origin: 'Admin', audience: 'Student', department: 'IT', method: 'QR Code', identifierRange: '', cutoff: '10:15', status: 'Completed', registrationRequired: false, registrationDeadline: null, requiredForAttendance: true, createdAt: null, calendar_url: null, calendar_link_reason: null },
  ],
  attendance: [
    { id: 'attendance-1', revision: 0, eventId: 'event-winter-id', personId: 'student-1', name: 'Hanna Badana', role: 'Student', department: 'IT', status: 'Present', scannedAt: '2026-02-01T10:15:00.000Z', source: 'Scan' },
    { id: 'attendance-2', revision: 0, eventId: 'event-autumn-id', personId: 'student-2', name: 'Ben Cruz', role: 'Student', department: 'IT', status: 'Late', source: 'Scan' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGoogleDriveStatus.mockResolvedValue({ enabled: true, connected: true });
  mockSaveAttendanceReportToDrive.mockResolvedValue({ id: 'drive-file-1', name: 'Report.pdf', duplicate: false });
  mockLogAttendanceReportExport.mockResolvedValue(undefined);
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:attendance-report'),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReportsSection', () => {
  it('omits the Absent summary card while retaining the other report totals', () => {
    render(<ReportsSection state={emptyState} onNavigate={vi.fn()} />);

    expect(screen.getByText('Present')).toBeInTheDocument();
    expect(screen.getByText('Late')).toBeInTheDocument();
    expect(screen.getByText('Records')).toBeInTheDocument();
    expect(screen.queryByText('Absent')).not.toBeInTheDocument();
  });

  it('keeps the existing PDF download action and filename behavior', async () => {
    let downloadName = '';
    let downloadHref = '';
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadName = this.download;
      downloadHref = this.href;
    });
    render(<ReportsSection state={emptyState} onNavigate={vi.fn()} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Student PDF' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(mockLogAttendanceReportExport).toHaveBeenCalledWith('student'));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledOnce());
    expect(anchorClick).toHaveBeenCalledOnce();
    expect(downloadName).toBe('COT_student_attendance_report.pdf');
    expect(downloadHref).toBe('blob:attendance-report');
  });

  it('does not download an attendance report when the export cannot be recorded', async () => {
    mockLogAttendanceReportExport.mockRejectedValue(new Error('Audit service unavailable.'));
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ReportsSection state={emptyState} onNavigate={vi.fn()} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Student PDF' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The PDF was not downloaded because its export could not be recorded');
    expect(anchorClick).not.toHaveBeenCalled();
  });

  it('uploads the currently previewed PDF and reports the result', async () => {
    render(<ReportsSection state={emptyState} onNavigate={vi.fn()} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Faculty PDF' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Save to Google Drive' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockSaveAttendanceReportToDrive).toHaveBeenCalledWith(
      'faculty',
      'COT_faculty_attendance_report.pdf',
      expect.any(Blob),
    );
    expect(screen.getByText('Report.pdf was saved privately to your Google Drive.')).toBeInTheDocument();
  });

  it('searches report rows and shows event titles instead of IDs', () => {
    render(<ReportsSection state={reportState} onNavigate={vi.fn()} />);

    expect(screen.getAllByTestId('report-event-name')).toHaveLength(2);
    expect(screen.queryByText('event-winter-id')).not.toBeInTheDocument();
    expect(screen.queryByText('Per-person attendance')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Percentage' })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Department / course' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Attendance date' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Sort report rows' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sort descending/ })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('report-event-name').map(node => node.textContent)).toEqual(['Autumn Forum', 'Winter Fair']);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search report rows' }), { target: { value: 'Hanna' } });
    expect(screen.getAllByTestId('report-row')).toHaveLength(1);
    expect(screen.getByTestId('report-event-name')).toHaveTextContent('Winter Fair');
    const reportRow = screen.getByTestId('report-row');
    expect(reportRow.querySelectorAll('td')[2]).toContainElement(screen.getByTestId('report-department'));
    expect(screen.getByTestId('report-department')).toHaveTextContent('IT');
    expect(reportRow.querySelectorAll('td')[3]).toContainElement(screen.getByTestId('report-attendance-date'));
    expect(screen.getByTestId('report-attendance-date')).toHaveTextContent(new Date('2026-02-01T10:15:00.000Z').toLocaleDateString());
    expect(reportRow.querySelectorAll('td')[4]).not.toContainElement(screen.getByTestId('report-department'));
  });

  it('filters report rows by event audience', () => {
    render(<ReportsSection state={reportState} onNavigate={vi.fn()} />);

    expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('End date')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter reports by role' })).not.toBeInTheDocument();
    const audienceFilter = screen.getByRole('combobox', { name: 'Filter reports by audience' });
    expect(audienceFilter.querySelector('option[value="All"]')).not.toBeInTheDocument();

    fireEvent.change(audienceFilter, { target: { value: 'Student' } });
    expect(screen.getAllByTestId('report-row')).toHaveLength(1);
    expect(screen.getByTestId('report-event-name')).toHaveTextContent('Autumn Forum');

    fireEvent.change(audienceFilter, { target: { value: '' } });
    expect(screen.getAllByTestId('report-row')).toHaveLength(2);
  });

  it('shows compact attendance cards with essential participant details only', () => {
    const event = reportState.events[0];
    const record = {
      ...reportState.attendance[0],
      qualification: 'Pending' as const,
      qualificationReason: 'Duration pending',
      verifiedSeconds: 30,
      requiredAttendanceMinutes: 10,
      locationState: 'inside' as const,
      lastLocationAt: '2026-02-01T10:30:00.000Z',
      trackingState: 'tracking' as const,
    };

    render(<AttendanceSection events={[event]} attendance={[record]} users={reportState.users} />);

    expect(screen.getByTestId('attendance-event-title')).toHaveTextContent('Winter Fair');
    expect(screen.getByTestId('attendance-record')).toHaveTextContent('Hanna Badana');
    expect(screen.getByTestId('attendance-record')).toHaveTextContent('Present');
    for (const header of ['Verified in-zone', 'Required', 'Progress', 'Location', 'Last update', 'Tracking', 'Qualification']) {
      expect(screen.queryByRole('columnheader', { name: header })).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Qualified')).not.toBeInTheDocument();
    expect(screen.queryByText('Pending duration')).not.toBeInTheDocument();
  });
});
