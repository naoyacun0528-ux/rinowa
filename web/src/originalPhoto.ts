/** 相手から届くMIMEを、そのまま拡張子や実行可能な形式にしない。 */
export function originalPhotoType(value: string | undefined) {
  const types: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif', 'image/gif': 'gif',
  };
  return value && types[value] ? { mime: value, extension: types[value] }
    : { mime: 'application/octet-stream', extension: 'bin' };
}
