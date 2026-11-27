export const errorCodes = [
  "BAD_REQUEST", "OWNER_REQUIRED", "OWNER_KEY_INVALID", "ORIGIN_DENIED", "CSRF_DENIED",
  "TARGET_DENIED", "TARGET_UNREACHABLE", "SSH_TIMEOUT", "SSH_PROTOCOL",
  "HOST_KEY_CHANGED", "VERIFY_FIRST", "AUTH_FAILED", "AUTH_UNSUPPORTED", "SSH_KEY_INVALID",
  "DISCONNECTED", "BUSY", "INFO_UNAVAILABLE", "WORKSPACE_MISSING",
  "WORKSPACE_DENIED", "PATH_DENIED", "NOT_FOUND", "ALREADY_EXISTS", "NOT_EMPTY",
  "FILE_TOO_LARGE", "FILE_LIMIT", "TRANSFER_INTERRUPTED", "FILE_OPERATION_FAILED", "INTERNAL",
  "DEPLOY_INPUT", "SOURCE_NOT_FOUND", "SOURCE_UNREACHABLE", "SOURCE_RATE_LIMITED", "PRESET_UNSUPPORTED",
  "DEPLOY_REVIEW_REQUIRED", "DEPLOY_NOT_READY", "DEPLOY_TIMEOUT", "REMOTE_MUTATION_FAILED", "SETUP_NOT_ALLOWED",
  "HEALTH_FAILED", "PREVIEW_UNAVAILABLE", "RELEASE_NOT_FOUND",
] as const;

export type ErrorCode = (typeof errorCodes)[number];
export type Target = { host: string; port: number; username: string };
export type SavedTarget = Target & { fingerprint: string };
export type HostVerification = { token: string; fingerprint: string; known: boolean };
export type CheckStatus = "passed" | "needs_action" | "not_checked";
export type CheckId = "ubuntu" | "architecture" | "workspace" | "disk" | "git" | "docker" | "dockerAccess" | "ports";
export type Check = { id: CheckId; status: CheckStatus; value?: string; reason?: ErrorCode };
export type Overview = {
  target: SavedTarget;
  os: string | null;
  architecture: string | null;
  ramBytes: number | null;
  diskAvailableBytes: number | null;
  diskTotalBytes: number | null;
  workspace: "ready" | "missing" | "denied";
  checks: Check[];
};
export type SessionView = { csrf: string; connected: SavedTarget | null; lastTarget: SavedTarget | null; maxFileBytes: number };
export type FileEntry = { name: string; type: "file" | "folder" | "unsupported"; size: number; modifiedAt: string | null };
export type FileListing = { path: string; entries: FileEntry[] };

export const limits = {
  fileBytes: 25 * 1024 * 1024,
  maxEntries: 2000,
  verificationMs: 5 * 60 * 1000,
} as const;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, string>;

  constructor(code: ErrorCode, status: number, details?: Record<string, string>) {
    super(code);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export * from "./deploy.ts";
