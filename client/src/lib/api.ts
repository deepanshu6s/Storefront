export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiSuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    pagination?: PaginationMeta;
  };
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly requestId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export interface ReadinessResponse {
  status: 'ok' | 'degraded' | 'unavailable';
  checks: {
    postgres: { status: 'up' | 'down'; latencyMs: number };
    redis: { status: 'up' | 'degraded' | 'disabled'; latencyMs: number };
  };
  timestamp: string;
}

export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';
const CSRF_COOKIE_NAMES = ['__Host-sf_csrf', 'sf_csrf'];

export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const cookies = document.cookie.split(';');
  const found = new Map<string, string>();
  for (const part of cookies) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (CSRF_COOKIE_NAMES.includes(key)) {
      found.set(key, decodeURIComponent(part.slice(eqIdx + 1).trim()));
    }
  }
  for (const name of CSRF_COOKIE_NAMES) {
    const val = found.get(name);
    if (val) return val;
  }
  return null;
}

export async function fetchReadiness(): Promise<ReadinessResponse> {
  const response = await fetch(`${API_BASE}/health/ready`, {
    headers: { Accept: 'application/json' },
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new Error('Readiness endpoint returned a non-JSON response');
  }
  const data = (await response.json()) as Partial<ReadinessResponse>;
  if (!data || typeof data.status !== 'string' || !data.checks?.postgres || !data.checks?.redis) {
    throw new Error('Readiness endpoint returned an unexpected payload');
  }
  return data as ReadinessResponse;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  accessToken?: string | null;
  includeCsrf?: boolean;
  signal?: AbortSignal;
}

export async function rawApiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiSuccessEnvelope<T>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.accessToken) {
    headers['Authorization'] = `Bearer ${options.accessToken}`;
  }
  if (options.includeCsrf) {
    const csrf = readCsrfCookie();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const response = await fetch(`${API_BASE}/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? await response.json() : null;

  if (!response.ok) {
    const errEnv = payload as Partial<ApiErrorEnvelope> | null;
    throw new ApiError(
      response.status,
      errEnv?.error?.code ?? 'REQUEST_FAILED',
      errEnv?.error?.message ?? `Request failed with status ${response.status}.`,
      errEnv?.error?.details,
      errEnv?.error?.requestId,
    );
  }

  return payload as ApiSuccessEnvelope<T>;
}
