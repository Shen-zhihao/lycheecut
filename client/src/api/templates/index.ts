import { apiUrl } from '@/lib/apiRequest';

export async function downloadTemplateBundle(base: string, token: string, id: string, hash: string) {
  const response = await fetch(apiUrl(base, `/templates/${encodeURIComponent(id)}/versions/${hash}/bundle`), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(180000),
  });
  if (!response.ok) throw Error('模板版本下载失败，请检查服务连接。');
  return response.text();
}
