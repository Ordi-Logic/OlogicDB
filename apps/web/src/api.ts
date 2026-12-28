export class ApiError extends Error {
  constructor(public code: string, public detail?: string) {
    super(code);
  }
}

export async function api<T>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${url}`, {
      method,
      headers: { 'x-ologicdb': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError('network');
  }
  if (!res.ok) await fail(res);
  return (await res.json().catch(() => ({}))) as T;
}

async function fail(res: Response): Promise<never> {
  const data = await res.json().catch(() => ({ error: 'internal' }));
  if (data.error === 'unauthenticated') window.dispatchEvent(new Event('ologicdb:signed-out'));
  throw new ApiError(data.error ?? 'internal', data.detail);
}

/** Télécharge un export ; `truncated` indique que la limite de lignes a été atteinte. */
export async function download(url: string, body: unknown, filename: string): Promise<{ truncated: boolean }> {
  const res = await fetch(`/api${url}`, {
    method: 'POST',
    headers: { 'x-ologicdb': '1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new ApiError('network');
  });
  if (!res.ok) await fail(res);
  saveFile(await res.blob(), filename);
  return { truncated: res.headers.get('x-ologicdb-truncated') === '1' };
}

/** Envoie un fichier tel quel, sans le charger en mémoire. */
export async function upload<T>(url: string, file: Blob): Promise<T> {
  const res = await fetch(`/api${url}`, { method: 'POST', headers: { 'x-ologicdb': '1', 'content-type': 'application/octet-stream' }, body: file }).catch(() => {
    throw new ApiError('network');
  });
  if (!res.ok) await fail(res);
  return (await res.json()) as T;
}

export function saveFile(content: Blob, filename: string) {
  const href = URL.createObjectURL(content);
  const link = Object.assign(document.createElement('a'), { href, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
