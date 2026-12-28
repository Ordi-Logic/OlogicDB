export class ApiError extends Error {
  constructor(public code: string, public detail?: string) {
    super(code);
  }
}

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${url}`, {
      method,
      headers: { 'x-ologicdb': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('network');
  }
  const data = await res.json().catch(() => ({ error: 'internal' }));
  if (!res.ok) {
    if (data.error === 'unauthenticated') window.dispatchEvent(new Event('ologicdb:signed-out'));
    throw new ApiError(data.error ?? 'internal', data.detail);
  }
  return data as T;
}
