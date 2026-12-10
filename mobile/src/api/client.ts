import { API_URL } from '@/config';

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
let onAccessExpired: (() => void) | null = null;
let activeCompanyId: number | null = null;
let onCompanyChanged: ((body: CompanyChangedBody) => void) | null = null;

/** 409 COMPANY_CHANGED: the session's clinic is not the one this screen shows. */
export type CompanyChangedBody = {
  code: 'COMPANY_CHANGED';
  message: string;
  activeCompanyId: number | null;
  activeCompanyName: string | null;
  requestedCompanyId: number;
};

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken() {
  return authToken;
}

/** Called when an authenticated request gets 401 (expired/revoked session). */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

/** Called when the active clinic's access ended (403 ACCESS_EXPIRED): reload the user to show the notice. */
export function setAccessExpiredHandler(handler: (() => void) | null) {
  onAccessExpired = handler;
}

/** Clinic shown by the app: sent as X-Company-Id so the server refuses requests meant for another one. */
export function setActiveCompanyId(id: number | null) {
  activeCompanyId = id;
}

/** Called when the server's active clinic is not the one the app shows (409 COMPANY_CHANGED). */
export function setCompanyChangedHandler(handler: ((body: CompanyChangedBody) => void) | null) {
  onCompanyChanged = handler;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

export function apiUrl(path: string) {
  return path.startsWith('http') ? path : `${API_URL}${path}`;
}

export function authHeaders(): Record<string, string> {
  return authToken ? { Authorization: `Bearer ${authToken}` } : {};
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
};

function buildQuery(query?: RequestOptions['query']) {
  if (!query) return '';
  const params = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return params.length ? `?${params.join('&')}` : '';
}

async function parseError(res: Response) {
  let body: any;
  const text = await res.text();
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  const message =
    (body && typeof body === 'object' && (body.message || body.error)) ||
    (typeof body === 'string' && body) ||
    res.statusText ||
    'Erro na requisição';
  return new ApiError(res.status, String(message), body);
}

/** JSON request to the ConsultaPsi API (Bearer session token). */
export async function api<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, query } = options;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;

  const res = await fetch(apiUrl(path) + buildQuery(query), {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...authHeaders(),
      ...(activeCompanyId ? { 'X-Company-Id': String(activeCompanyId) } : {}),
    },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });

  if (!res.ok) {
    const error = await parseError(res);
    // A 401 about the Google connection (meetings, care e-mails) is not our session expiring
    const googleError = /google/i.test(error.message) || (error.body as any)?.error === 'GOOGLE_TOKEN_EXPIRED';
    if (res.status === 401 && authToken && onUnauthorized && !googleError) onUnauthorized();
    if (res.status === 403 && (error.body as any)?.code === 'ACCESS_EXPIRED') onAccessExpired?.();
    if (res.status === 409 && (error.body as any)?.code === 'COMPANY_CHANGED') {
      onCompanyChanged?.(error.body as CompanyChangedBody);
    }
    throw error;
  }
  if (res.status === 204) return undefined as T;

  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}
