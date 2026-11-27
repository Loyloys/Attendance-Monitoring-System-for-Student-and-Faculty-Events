export function normalizeApiPath(pathname = '') {
  const path = String(pathname).split(/[?#]/, 1)[0] || '/';
  const withoutApi = path.replace(/^\/api(?=\/|$)/i, '');
  const withoutVersion = withoutApi.replace(/^\/v\d+(?=\/|$)/i, '');
  return (withoutVersion || '/').toLowerCase();
}
