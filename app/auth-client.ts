export function recoverSession(status: number, error: unknown) {
  if (status === 401 || (status === 403 && error === 'forbidden_role')) window.location.replace('/');
}
