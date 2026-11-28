/**
 * API Client Utility
 * Automatically handles NEXT_PUBLIC_API_URL resolution, web-client identification,
 * and Bearer authentication so the website can communicate with the app backend.
 */

function cleanBaseUrl(raw: string): string {
  return raw.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '');
}

export const WEB_CLIENT_HEADER = 'x-samsspace-client';
export const WEB_CLIENT_KEY = (process.env.NEXT_PUBLIC_WEB_CLIENT_KEY || 'samsspace-web-only').trim();
export const SESSION_TOKEN_KEY = 'np_session_token';

export function getStoredSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    // Remove bearer tokens left by versions that persisted them in localStorage.
    localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch { /* Storage may be restricted. */ }
  try { return sessionStorage.getItem(SESSION_TOKEN_KEY); } catch { return null; }
}

export function storeSessionToken(token: string): void {
  if (typeof window === 'undefined') return;
  try { localStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* Storage may be restricted. */ }
  try {
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    // Same-origin requests can still use the HttpOnly session cookie.
  }
}

export function clearStoredSessionToken(): void {
  if (typeof window === 'undefined') return;
  try { sessionStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* Ignore storage restrictions. */ }
  try { localStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* Ignore storage restrictions. */ }
}

export function getApiUrl(path: string): string {
  let base = cleanBaseUrl(process.env.NEXT_PUBLIC_API_URL || '');

  // Allow client-side runtime override if saved in localStorage
  if (typeof window !== 'undefined' && !base) {
    try {
      const customApi = localStorage.getItem('np_custom_api_url');
      if (customApi) {
        base = cleanBaseUrl(customApi);
      }
    } catch {
      // Storage access may be restricted in some embedded webviews
    }
  }

  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${cleanPath}` : cleanPath;
}

export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const url = getApiUrl(path);
  const headers = new Headers(options.headers || {});

  if (!headers.has(WEB_CLIENT_HEADER)) {
    headers.set(WEB_CLIENT_HEADER, WEB_CLIENT_KEY);
  }

  // Attach the tab-scoped bearer token when a cross-origin backend needs it.
  if (typeof window !== 'undefined') {
    try {
      const token = getStoredSessionToken();
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // Storage access may be restricted in some embedded webviews
    }
  }

  let isCrossOrigin = false;
  if (typeof window !== 'undefined') {
    try {
      isCrossOrigin = new URL(url, window.location.href).origin !== window.location.origin;
    } catch {
      // Keep the same-origin default and let fetch report malformed URLs.
    }
  }

  // Cross-origin API calls authenticate with JSON tokens / Bearer headers;
  // omitting cookies avoids third-party cookie & credentialed-CORS failures on login and API calls.
  const finalOptions: RequestInit = {
    ...options,
    headers,
    credentials: isCrossOrigin ? 'omit' : options.credentials || 'include',
  };

  return fetch(url, finalOptions);
}
