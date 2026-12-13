export const BACKUP_PASSWORD_HINT = '半角8〜16文字で、英字・数字・記号をそれぞれ1文字以上含めてください。';
export function validBackupPassword(value: string) {
  return /^[!-~]{8,16}$/.test(value) && /[A-Za-z]/.test(value) && /[0-9]/.test(value) && /[^A-Za-z0-9]/.test(value);
}
