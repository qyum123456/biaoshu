export interface PasswordChangeRequiredResponse {
  password_change_required: true;
  password_change_token: string;
  expires_in: number;
}

export interface AuthenticatedUserResponse {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
}

export interface AuthenticatedResponse {
  token: string;
  user: AuthenticatedUserResponse;
}

export interface ExpiringInitialPasswordChangeSession {
  expiresAt: number;
}

export interface InitialPasswordChangeFailure {
  terminal: boolean;
  message: string;
}

export function canSubmitInitialPasswordChange(password: string, confirmation: string): boolean {
  return password.length > 0 && password === confirmation;
}

export function preventInitialPasswordDialogDismiss(event: { preventDefault(): void }): void {
  event.preventDefault();
}

export function shouldResetInitialPasswordDialogState(
  open: boolean,
  previousExpiresAt: number | null,
  expiresAt: number | null,
): boolean {
  return !open || previousExpiresAt !== expiresAt;
}

export function classifyInitialPasswordChangeFailure(
  status: number | undefined,
  serverMessage: unknown,
  localMessage: string,
): InitialPasswordChangeFailure {
  const terminal = status === 401 || status === 403 || status === 409;
  const message = typeof serverMessage === 'string' && serverMessage.trim()
    ? serverMessage
    : /[\u3400-\u9fff]/.test(localMessage)
      ? localMessage
      : '密码修改失败，请稍后重试';
  return { terminal, message };
}

export function isPasswordChangeRequiredResponse(value: unknown): value is PasswordChangeRequiredResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Record<string, unknown>;
  return response.password_change_required === true
    && typeof response.password_change_token === 'string'
    && response.password_change_token.length > 0
    && typeof response.expires_in === 'number'
    && Number.isInteger(response.expires_in)
    && response.expires_in > 0
    && response.expires_in <= 600;
}

export function isAuthenticatedResponse(value: unknown): value is AuthenticatedResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Record<string, unknown>;
  const user = response.user;
  if (!user || typeof user !== 'object') return false;
  const authUser = user as Record<string, unknown>;
  return typeof response.token === 'string'
    && response.token.length > 0
    && typeof authUser.id === 'number'
    && Number.isInteger(authUser.id)
    && authUser.id > 0
    && typeof authUser.username === 'string'
    && authUser.username.length > 0
    && (authUser.displayName === null || typeof authUser.displayName === 'string')
    && typeof authUser.role === 'string'
    && authUser.role.length > 0;
}

export function isActiveInitialPasswordChangeSession<T extends ExpiringInitialPasswordChangeSession>(
  expected: T,
  current: T | null,
  now = Date.now(),
): boolean {
  return current === expected && now < expected.expiresAt;
}
