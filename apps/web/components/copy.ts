import type { CheckId, CheckStatus, ErrorCode } from "@mugambo/shared";

export const en = {
  brand: "Mugambo",
  product: "Server Toolkit",
  connect: "Connect",
  overview: "Overview",
  files: "Files",
  connected: "Connected",
  offline: "Not connected",
  workspace: "Server workspace",
  local: "Local control panel",
  titleConnect: "Connect your server",
  titleFiles: "Manage files",
  titleOverview: "Server overview",
  load: "Loading your workspace…",
  coming: "Later milestones",
  introConnect: "Enter your server details. Mugambo checks its identity before asking for your SSH password.",
  introFiles: "Browse and manage files stored on your server. These files stay there when you disconnect.",
  introOverview: "See what your server has and what still needs attention. These checks don’t change anything on the server.",
} as const;

export const messages: Record<ErrorCode, string> = {
  BAD_REQUEST: "Check the information you entered and try again.",
  OWNER_REQUIRED: "Your local owner session ended. Open the private link printed when Mugambo starts.",
  OWNER_KEY_INVALID: "That owner access key didn’t match. Use the private link printed when Mugambo starts.",
  ORIGIN_DENIED: "Open Mugambo at its local 127.0.0.1 address, then try again.",
  CSRF_DENIED: "This page no longer has access to make changes. Refresh it and try again.",
  TARGET_DENIED: "This address is not allowed. Use a public server or an explicitly allowed local test address and port.",
  TARGET_UNREACHABLE: "Mugambo couldn’t reach the server. Check the address, SSH port and whether the server is running.",
  SSH_TIMEOUT: "The server didn’t respond in time. Check the connection and try again.",
  SSH_PROTOCOL: "Mugambo couldn’t complete a secure SSH handshake. Confirm this is the SSH port and that the server has a supported host key.",
  HOST_KEY_CHANGED: "The server offered a different fingerprint. Mugambo stopped before sending your password.",
  VERIFY_FIRST: "Check the server fingerprint again before continuing. Verification expires after five minutes.",
  AUTH_FAILED: "The server didn’t accept that username and password. Check them before trying again.",
  AUTH_UNSUPPORTED: "This server doesn’t offer password-only SSH login. Key and multi-step sign-in aren’t available in this version.",
  DISCONNECTED: "The SSH connection ended. Reconnect your server to continue.",
  BUSY: "Another server action is still running. Wait for it to finish, then try again.",
  INFO_UNAVAILABLE: "Server details are unavailable. Check the SSH account can read system information, then refresh.",
  WORKSPACE_MISSING: "There isn’t a Mugambo workspace for this SSH user yet. Create one to manage files.",
  WORKSPACE_DENIED: "Mugambo couldn’t open a private workspace for this SSH user. Check SFTP access and folder ownership and permissions.",
  PATH_DENIED: "This name or location can’t be used. Stay inside your workspace and avoid symbolic links.",
  NOT_FOUND: "That item no longer exists here. Refresh the file list and try again.",
  ALREADY_EXISTS: "An item with that name already exists. Choose a different name.",
  NOT_EMPTY: "Only empty folders can be deleted. Move or delete the folder’s contents first.",
  FILE_TOO_LARGE: "This file exceeds your workspace transfer limit. Try a smaller file.",
  FILE_LIMIT: "This folder has too many items to list. Split the files into smaller folders and retry.",
  TRANSFER_INTERRUPTED: "The transfer was interrupted. Refresh the list before trying again.",
  FILE_OPERATION_FAILED: "The server couldn’t finish the file action. Check permissions and free space, then retry.",
  INTERNAL: "Mugambo couldn’t finish the request. Try again. If it keeps happening, check the local setup.",
};

export const checkLabels: Record<CheckId, string> = {
  ubuntu: "Ubuntu version",
  architecture: "CPU architecture",
  workspace: "Workspace access",
  disk: "Available disk space",
  git: "Git",
  docker: "Docker Engine",
  dockerAccess: "Docker permissions",
  ports: "Application ports",
};
export const checkStates: Record<CheckStatus, string> = {
  passed: "Passed", needs_action: "Needs action", not_checked: "Not checked",
};

export function formatBytes(bytes: number | null) {
  if (bytes === null) return "Not checked";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const group = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024))));
  return `${new Intl.NumberFormat("en", { maximumFractionDigits: group === 0 ? 0 : 1 }).format(bytes / (1024 ** group))} ${units[group]}`;
}
