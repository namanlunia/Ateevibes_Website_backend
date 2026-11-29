export function resolveAdminApiBaseUrl(rawUrl: string | undefined, isProd: boolean): string {
  const trimmed = rawUrl?.trim();
  if (isProd) {
    if (!trimmed || !trimmed.startsWith('https://')) {
      throw new Error('VITE_API_BASE_URL must be set to an https:// URL in production builds.');
    }
    return trimmed.replace(/\/$/, '');
  }
  return (trimmed || 'http://localhost:3000/api/v1').replace(/\/$/, '');
}

const API_BASE_URL = resolveAdminApiBaseUrl(import.meta.env.VITE_API_BASE_URL, import.meta.env.PROD);

export class ApiError extends Error {
  statusCode: number;
  data: any;

  constructor(message: string, statusCode: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.data = data;
  }
}

let refreshPromise: Promise<boolean> | null = null;

function clearAdminSession() {
  localStorage.removeItem('atv_admin_access_token');
  localStorage.removeItem('atv_admin_refresh_token');
  localStorage.removeItem('atv_admin_user');
}

async function attemptAdminTokenRefresh(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refreshToken = localStorage.getItem('atv_admin_refresh_token');
    if (!refreshToken) return false;

    const url = `${API_BASE_URL.replace(/\/$/, '')}/auth/refresh`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });

      if (!res.ok) {
        clearAdminSession();
        return false;
      }

      const data = await res.json().catch(() => null);
      if (data?.accessToken) {
        localStorage.setItem('atv_admin_access_token', data.accessToken);
        if (data.refreshToken) {
          localStorage.setItem('atv_admin_refresh_token', data.refreshToken);
        }
        return true;
      }

      clearAdminSession();
      return false;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function apiClient<T = any>(
  endpoint: string,
  options: RequestInit = {},
  isRetry = false,
): Promise<T> {
  const token = localStorage.getItem('atv_admin_access_token');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const url = `${API_BASE_URL.replace(/\/$/, '')}/${endpoint.replace(/^\//, '')}`;

  try {
    const res = await fetch(url, {
      ...options,
      headers,
    });

    if (res.status === 401 && !endpoint.includes('auth/')) {
      if (!isRetry && (await attemptAdminTokenRefresh())) {
        return apiClient<T>(endpoint, options, true);
      }
      clearAdminSession();
      window.location.href = '/login';
      throw new ApiError('Session expired. Please log in again.', 401);
    }

    const data = await res.json().catch(() => null);

    if (!res.ok) {
      const errorMsg = data?.message || `HTTP ${res.status}: ${res.statusText}`;
      throw new ApiError(errorMsg, res.status, data);
    }

    return data as T;
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      err.message || 'Unable to communicate with the commerce API. Ensure the backend server is running.',
      0,
    );
  }
}
