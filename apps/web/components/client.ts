import { errorCodes, type ErrorCode } from "@mugambo/shared";

export class RequestError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, string>;
  constructor(code: ErrorCode, details?: Record<string, string>) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

export async function api<T>(route: string, options?: { method?: string; body?: object | File; csrf?: string; signal?: AbortSignal }): Promise<T> {
  const { method, body, csrf, signal } = options ?? {};
  const headers: Record<string, string> = {};
  if (csrf) headers["X-Mugambo-CSRF"] = csrf;
  const file = body instanceof File;
  if (body) headers["Content-Type"] = file ? "application/octet-stream" : "application/json";
  let response: Response;
  try {
    response = await fetch("/api" + route, {
      method, cache: "no-store", credentials: "same-origin", signal, headers, body: file ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new RequestError(file ? "TRANSFER_INTERRUPTED" : "INTERNAL");
  }
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const code = result?.error?.code;
    throw new RequestError(errorCodes.includes(code) ? code : "INTERNAL", result?.error?.details);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function asRequestError(error: unknown) {
  return error instanceof RequestError ? error : new RequestError("INTERNAL");
}

export function fileQuery(path: string, name?: string) {
  return new URLSearchParams(name === undefined ? { path } : { path, name }).toString();
}
