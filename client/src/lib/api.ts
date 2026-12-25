export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface ReadinessResponse {
  status: 'ok' | 'degraded' | 'unavailable';
  checks: {
    postgres: { status: 'up' | 'down'; latencyMs: number };
    redis: { status: 'up' | 'degraded' | 'disabled'; latencyMs: number };
  };
  timestamp: string;
}

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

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
