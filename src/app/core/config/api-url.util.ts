import { environment } from '../../../environments/environment';

/**
 * Resolves a REST API endpoint URL from a relative path (e.g. '/api/auth').
 * - In production builds, prefixes the configured `environment.apiBaseUrl` (single source of truth).
 * - In development (browser), returns the same-origin relative path ('/api/...') so Angular's
 *   dev proxy (proxy.conf.json) forwards requests to http://localhost:8080 seamlessly over
 *   localhost, LAN Wi-Fi, and HTTPS ngrok tunnels (avoiding Mixed Content and CORS issues).
 * - During SSR (server-side rendering without `window`), targets http://localhost:8080 directly.
 */
export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const configuredBase = (environment.apiBaseUrl || '').trim().replace(/\/+$/, '');

  if (configuredBase.length > 0) {
    return `${configuredBase}${normalizedPath}`;
  }

  if (typeof window === 'undefined') {
    return `http://localhost:8080${normalizedPath}`;
  }

  return normalizedPath;
}
