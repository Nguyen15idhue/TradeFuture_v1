const TOKEN_KEY = 'copilot.controlToken';

export function getControlToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setControlToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage may be unavailable; requests will run without a token.
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');

  const token = getControlToken();
  if (token) headers.set('x-control-token', token);

  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    if (response.status === 401) {
      try {
        window.dispatchEvent(new Event('copilot:unauthorized'));
      } catch {
        // no window (tests)
      }
    }
    const body = await response.text().catch(() => '');
    throw new Error(`API ${response.status}: ${body || response.statusText}`);
  }

  return (await response.json()) as T;
}

// Cho phép mở nhanh bằng ?token=... (token bị xoá khỏi URL ngay sau khi lưu).
try {
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get('token');
    if (fromUrl) {
      setControlToken(fromUrl.trim());
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.toString());
    }
  }
} catch {
  // ignore malformed URL
}
