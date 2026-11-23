export const DEFAULT_INITIAL_ADMIN_USERNAME = 'admin';
export const DEFAULT_INITIAL_ADMIN_PASSWORD = 'admin';

export function validateInitialPassword(password: string): string[] {
  if (!password.length) return ['请输入新密码'];
  if (password === DEFAULT_INITIAL_ADMIN_PASSWORD) return ['新密码不能使用默认密码'];
  return [];
}
