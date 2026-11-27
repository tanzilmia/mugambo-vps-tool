import type { Client, ClientChannel } from "ssh2";
import { AppError, type Check, type Overview, type SavedTarget } from "@mugambo/shared";

const inspection = String.raw`export LC_ALL=C
printf 'home=%s\n' "$HOME"
printf 'uid=%s\n' "$(id -u 2>/dev/null)"
if [ -r /etc/os-release ]; then
  printf 'os=%s\n' "$(awk -F= '$1 == "PRETTY_NAME" {sub(/^[^=]+=/, ""); gsub(/^"|"$/, ""); print; exit}' /etc/os-release)"
  printf 'id=%s\n' "$(awk -F= '$1 == "ID" {gsub(/"/, "", $2); print $2; exit}' /etc/os-release)"
  printf 'version=%s\n' "$(awk -F= '$1 == "VERSION_ID" {gsub(/"/, "", $2); print $2; exit}' /etc/os-release)"
fi
printf 'arch=%s\n' "$(uname -m 2>/dev/null)"
if [ -r /proc/meminfo ]; then
  printf 'ramKiB=%s\n' "$(awk '$1 == "MemTotal:" {print $2; exit}' /proc/meminfo)"
fi
fs="$HOME"
if [ -d "$HOME/.mugambo/workspace" ] && [ ! -L "$HOME/.mugambo" ] && [ ! -L "$HOME/.mugambo/workspace" ]; then
  fs="$HOME/.mugambo/workspace"
fi
df -Pk -- "$fs" 2>/dev/null | awk 'NR == 2 {print "diskKiB=" $2 "\ndiskFreeKiB=" $4}'
if command -v git >/dev/null 2>&1; then
  printf 'git=%s\n' "$(git --version 2>/dev/null)"
else
  printf 'gitState=missing\n'
fi
if command -v docker >/dev/null 2>&1; then
  printf 'docker=%s\n' "$(docker --version 2>/dev/null)"
  if [ ! -S /var/run/docker.sock ]; then
    printf 'dockerAccess=no-socket\n'
  elif [ ! -w /var/run/docker.sock ]; then
    printf 'dockerAccess=denied\n'
  elif command -v timeout >/dev/null 2>&1; then
    if engine="$(timeout 4 env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host unix:///var/run/docker.sock info --format '{{.ServerVersion}}' 2>/dev/null)" && [ -n "$engine" ]; then
      printf 'engine=%s\n' "$engine"
    else
      printf 'dockerAccess=unreachable\n'
    fi
  fi
else
  printf 'dockerState=missing\n'
fi
`;

export function parseInspection(output: string): Map<string, string> {
  const keys = new Set(["home", "uid", "os", "id", "version", "arch", "ramKiB", "diskKiB", "diskFreeKiB", "git", "gitState", "docker", "dockerState", "engine", "dockerAccess"]);
  const fields = new Map<string, string>();
  for (const line of output.split("\n")) {
    const i = line.indexOf("=");
    const key = line.slice(0, i);
    const value = line.slice(i + 1);
    if (i > 0 && keys.has(key) && value.length <= 1024 && value && !/[\u0000-\u001f\u007f]/.test(value) && !fields.has(key)) {
      fields.set(key, value);
    }
  }
  return fields;
}

function bytes(fields: Map<string, string>, key: string) {
  const value = fields.get(key);
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const result = Number(value) * 1024;
  return Number.isSafeInteger(result) ? result : null;
}

export function summarize(target: SavedTarget, fields: Map<string, string>, workspace: Overview["workspace"]): Overview {
  const os = fields.get("os") ?? null;
  const architecture = fields.get("arch") ?? null;
  const diskAvailableBytes = bytes(fields, "diskFreeKiB");
  const engine = fields.get("engine");
  const docker = fields.get("docker");
  const git = fields.get("git");
  const status = (field: boolean | null) => field === null ? "not_checked" : field ? "passed" : "needs_action";
  const distro = fields.get("id");
  const version = fields.get("version");
  const checks: Check[] = [
    { id: "ubuntu", status: status(distro && version ? distro === "ubuntu" && version === "24.04" : null), value: os ?? undefined },
    { id: "architecture", status: status(architecture ? ["aarch64", "x86_64"].includes(architecture) : null), value: architecture ?? undefined },
    { id: "workspace", status: status(workspace === "ready"), reason: workspace === "denied" ? "WORKSPACE_DENIED" : workspace === "missing" ? "WORKSPACE_MISSING" : undefined },
    { id: "disk", status: status(diskAvailableBytes === null ? null : diskAvailableBytes >= 1024 ** 3) },
    { id: "git", status: git ? "passed" : fields.get("gitState") === "missing" ? "needs_action" : "not_checked", value: git },
    { id: "docker", status: engine ? "passed" : fields.get("dockerState") === "missing" ? "needs_action" : "not_checked", value: engine ?? docker },
    { id: "dockerAccess", status: engine ? "passed" : fields.has("dockerAccess") ? "needs_action" : "not_checked", value: fields.get("dockerAccess") },
    { id: "ports", status: "not_checked" },
  ];
  return { target, os, architecture, ramBytes: bytes(fields, "ramKiB"), diskAvailableBytes, diskTotalBytes: bytes(fields, "diskKiB"), workspace, checks };
}

export async function inspectServer(client: Client): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const failure = new AppError("INFO_UNAVAILABLE", 502);
    let stream: ClientChannel | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(failure);
      stream?.close();
    }, 7000);
    timer.unref();
    const finish = (error?: AppError, result?: Map<string, string>) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result ?? new Map());
    };
    client.exec(inspection, (error, channel) => {
      if (error) return finish(failure);
      if (timedOut) { channel.close(); return; }
      stream = channel;
      const output: Buffer[] = [];
      let received = 0;
      channel.on("error", () => finish(failure));
      channel.stderr.resume(); // Remote diagnostic text is never exposed.
      channel.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > 16384) {
          finish(failure);
          channel.close();
        } else output.push(chunk);
      });
      channel.once("close", () => finish(undefined, parseInspection(Buffer.concat(output).toString("utf8"))));
    });
  });
}
