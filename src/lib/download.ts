const OBJECT_URL_REVOKE_DELAY_MS = 10_000;

/**
 * 触发浏览器下载 Blob 文件，并延迟释放 Object URL 防止大文件或 Safari 尚未开始读取时提前失效。
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.download = filename;
  anchor.href = url;
  try {
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_REVOKE_DELAY_MS);
  }
}

/**
 * 将 UTF-8 文本内容封装为 Blob 并触发浏览器下载。
 */
export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'application/json',
): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  downloadBlob(blob, filename);
}
