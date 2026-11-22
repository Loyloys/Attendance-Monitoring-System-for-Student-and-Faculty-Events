/**
 * The department/program options offered on account-creation forms (Google
 * signup and the admin account editor).
 *
 * Mirrors DEPARTMENTS in backend/src/utils/domain.js. The server re-validates
 * every submission, so this list is a UX aid, not the security control.
 */
export const DEPARTMENTS: string[] = ['IT', 'BSEMC', 'BSFT', 'BSAT', 'BSET'];

export function normalizeDepartment(value: string | null | undefined): string {
  const department = String(value || '').trim();
  const compact = department.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['it', 'bsit', 'bachelorofscienceininformationtechnology', 'bsininformationtechnology', 'informationtechnology', 'informationtechnologytechnology'].includes(compact)) {
    return 'IT';
  }
  return department;
}