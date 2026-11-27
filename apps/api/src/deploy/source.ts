import { AppError, type DeploySettings, type EnvInput, type Preset, type Source, type SourceInspection } from "@mugambo/shared";

const repoName = /^[a-z\d_.-]{1,100}$/i;
const ownerName = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const branches = /^[A-Za-z\d_.\/-]{1,160}$/;
const directoryPart = /^[A-Za-z\d_@.-]{1,100}$/;
const healthPart = /^[A-Za-z\d_./~-]{0,199}$/;
const blockedEnv = new Set(["PORT", "HOST", "HOSTNAME", "NODE_ENV", "PATH", "HOME", "MUGAMBO_DATA_DIR"]);
const invalid = () => new AppError("DEPLOY_INPUT", 400);
export const commitPattern = /^[a-f0-9]{40}$/;
export const idPattern = /^[a-f0-9]{24}$/;
export const nodeImage = "node:24.22.1-bookworm-slim";

export function sourceOf(input: Record<string, unknown>): Source {
  if (typeof input.repository !== "string" || input.repository.length > 240
    || typeof input.branch !== "string" || typeof input.directory !== "string") throw invalid();
  const matched = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(input.repository.trim());
  if (!matched || !ownerName.test(matched[1]) || !repoName.test(matched[2]) || /^\.{1,2}$/.test(matched[2])) throw invalid();
  const branch = input.branch.trim();
  if (!branches.test(branch) || branch.startsWith("-") || branch.includes("..")
    || branch.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) throw invalid();
  const directory = input.directory.trim();
  if (directory.length > 256 || (directory && directory.split("/").some((part) => !directoryPart.test(part) || part === "." || part === ".." || part.toLowerCase() === ".git"))) {
    throw invalid();
  }
  return { repository: `https://github.com/${matched[1].toLowerCase()}/${matched[2].toLowerCase()}`, branch, directory };
}

export function settingsOf(input: Record<string, unknown>): DeploySettings {
  const parsed = sourceOf(input);
  const { preset, port, healthPath } = input;
  if ((preset !== "node" && preset !== "next") || typeof port !== "number" || !Number.isInteger(port)
    || port < 1024 || port > 65535 || typeof healthPath !== "string" || !healthPath.startsWith("/")
    || !healthPart.test(healthPath.slice(1)) || healthPath.startsWith("//") || healthPath.split("/").some((part) => part === ".." || part === ".")) throw invalid();
  return { ...parsed, preset, port, healthPath };
}

export function environmentOf(input: unknown): EnvInput[] {
  if (!Array.isArray(input) || input.length > 24) throw invalid();
  const names = new Set<string>();
  let byteCount = 0;
  return input.map((item) => {
    if (!item || typeof item !== "object") throw invalid();
    const { name, value, secret } = item as Record<string, unknown>;
    if (typeof name !== "string" || !/^[A-Z_][A-Z_0-9]{0,63}$/.test(name) || blockedEnv.has(name)
      || names.has(name) || typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)
      || typeof secret !== "boolean" || (secret && (!value || value.length < 4))) throw invalid();
    byteCount += Buffer.byteLength(name) + Buffer.byteLength(value);
    if (byteCount > 6000) throw invalid();
    names.add(name);
    return { name, value, secret };
  });
}

export function presetOf(manifest: unknown): { preset: Preset; supported: Preset[]; name: string } {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new AppError("PRESET_UNSUPPORTED", 422);
  const data = manifest as { name?: unknown; packageManager?: unknown; scripts?: Record<string, unknown>; dependencies?: Record<string, unknown>; engines?: Record<string, unknown>; workspaces?: unknown };
  if (data.workspaces || (typeof data.packageManager === "string" && !data.packageManager.startsWith("npm@"))) throw new AppError("PRESET_UNSUPPORTED", 422);
  const name = typeof data.name === "string" && /^[a-z\d_.@/-]{1,100}$/i.test(data.name) ? data.name : "App";
  if (typeof data.dependencies?.next === "string") {
    if (typeof data.scripts?.build !== "string") throw new AppError("PRESET_UNSUPPORTED", 422);
    return { name, preset: "next", supported: typeof data.scripts.start === "string" ? ["next", "node"] : ["next"] };
  }
  if (typeof data.scripts?.start !== "string") throw new AppError("PRESET_UNSUPPORTED", 422);
  return { name, preset: "node", supported: ["node"] };
}

async function rawGitHub(path: string, method: "GET" | "HEAD") {
  try {
    const response = await fetch("https://raw.githubusercontent.com" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "Mugambo-Deployment" },
    });
    if (response.status === 404) throw new AppError("PRESET_UNSUPPORTED", 422);
    if ([403, 429].includes(response.status)) throw new AppError("SOURCE_RATE_LIMITED", 429);
    if (!response.ok) throw new AppError("SOURCE_UNREACHABLE", 502);
    if (method === "HEAD") return "";
    if (!response.body) throw new AppError("SOURCE_UNREACHABLE", 502);
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 64_000) throw new AppError("PRESET_UNSUPPORTED", 422);
      parts.push(chunk);
    }
    return Buffer.concat(parts).toString("utf8");
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("SOURCE_UNREACHABLE", 502);
  }
}

export async function inspectSource(source: Source, resolve: (source: Source) => Promise<string>): Promise<SourceInspection> {
  // The Git transport resolves the public ref without consuming GitHub's REST API read quota.
  const commit = await resolve(source);
  if (!commitPattern.test(commit)) throw new AppError("SOURCE_NOT_FOUND", 422);
  const name = source.repository.slice("https://github.com/".length);
  const subpath = source.directory ? source.directory.split("/").map(encodeURIComponent).join("/") + "/" : "";
  const prefix = "/" + name + "/" + commit + "/" + subpath;
  const [manifest] = await Promise.all([rawGitHub(prefix + "package.json", "GET"), rawGitHub(prefix + "package-lock.json", "HEAD")]);
  let data: unknown;
  try { data = JSON.parse(manifest); } catch { throw new AppError("PRESET_UNSUPPORTED", 422); }
  return { ...source, ...presetOf(data), commit, packageManager: "npm" };
}
