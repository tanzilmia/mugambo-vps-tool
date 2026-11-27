import { request } from "node:http";
import type { Client, ClientChannel } from "ssh2";
import ipaddr from "ipaddr.js";
import { AppError, type DeploymentReadiness, type DeploySettings, type EnvInput, type Source } from "@mugambo/shared";
import { inspectServer } from "./preflight.ts";

type Log = (chunk: string, stream: "stdout" | "stderr") => void;
type DeployContext = { project: string; release: string };
type DockerAccess = "direct" | "sudo";
const safeId = /^[a-f0-9]{24}$/;
const safeHash = /^[a-f0-9]{40}$/;
const recipeImage = "node:24.22.1-bookworm-slim";
export const deploymentMinDisk = 3 * 1024 ** 3;

const checkedId = (value: string) => {
  if (!safeId.test(value)) throw new AppError("DEPLOY_INPUT", 400);
  return value;
};

function shellWord(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function execute(client: Client, script: string, args: string[], seconds: number, log?: Log, stdin?: string) {
  return new Promise<string>((resolve, reject) => {
    let stream: ClientChannel | undefined;
    let complete = false;
    let exitCode: number | undefined;
    const stdout: Buffer[] = [];
    let bytes = 0;
    const completeWith = (error?: AppError) => {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      client.off("close", disconnected);
      if (error) reject(error);
      else resolve(Buffer.concat(stdout).toString("utf8"));
    };
    const disconnected = () => completeWith(new AppError("DISCONNECTED", 409));
    const timer = setTimeout(() => {
      completeWith(new AppError("DEPLOY_TIMEOUT", 504));
      stream?.close();
    }, (seconds + 15) * 1000);
    timer.unref();
    client.once("close", disconnected);
    const words = ["/usr/bin/timeout", "--kill-after=8s", `${seconds}s`, "/bin/sh", "-eu", "-c", script, "mugambo", ...args];
    client.exec(words.map(shellWord).join(" "), (error, channel) => {
      if (complete) { channel?.close(); return; }
      if (error) { completeWith(new AppError("REMOTE_MUTATION_FAILED", 502)); return; }
      stream = channel;
      channel.on("error", () => completeWith(new AppError("REMOTE_MUTATION_FAILED", 502)));
      channel.on("data", (data: Buffer) => {
        log?.(data.toString("utf8"), "stdout");
        if (!log && bytes < 32_768) {
          const capped = data.subarray(0, 32_768 - bytes);
          bytes += capped.length;
          stdout.push(capped);
        }
      });
      channel.stderr.on("data", (data: Buffer) => log?.(data.toString("utf8"), "stderr"));
      channel.on("exit", (code: number) => { exitCode = code; });
      channel.on("close", () => {
        if (exitCode === 0) completeWith();
        else if (exitCode === 124 || exitCode === 137) completeWith(new AppError("DEPLOY_TIMEOUT", 504));
        else if (exitCode === undefined) disconnected();
        else completeWith(new AppError("REMOTE_MUTATION_FAILED", 502));
      });
      channel.end(stdin);
    });
  });
}

const dockerShell = String.raw`
mg_docker() {
  if [ "$access" = sudo ]; then
    /usr/bin/sudo -n /usr/bin/env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_CONFIG /usr/bin/docker --host unix:///var/run/docker.sock "$@"
  else
    /usr/bin/env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_CONFIG /usr/bin/docker --host unix:///var/run/docker.sock "$@"
  fi
}
`;

const takePaths = String.raw`
umask 077
project="$1"
release="$2"
access="$3"
base="$HOME/.mugambo"
apps="$base/deploys"
projectdir="$apps/$project"
job="$projectdir/$release"
src="$job/source"
image="mugambo-$project:$release"
container="mugambo-$project-$release"
network="mugambo-$project-net"
volume="mugambo-$project-data"
private_dir() {
  [ ! -L "$1" ]
  [ -d "$1" ] || mkdir -m 700 -- "$1"
  [ "$(realpath -e -- "$1")" = "$1" ]
  [ "$(stat -c %u -- "$1")" = "$(id -u)" ]
  [ "$((0$(stat -c %a -- "$1") & 022))" = 0 ]
}
`;

const inspectDocker = dockerShell + String.raw`
printf 'systemd=%s\n' "$(cat /proc/1/comm 2>/dev/null || true)"
if ! command -v systemd-detect-virt >/dev/null 2>&1; then
  printf 'hypervisor=unknown\n'
elif systemd-detect-virt --container --quiet; then
  printf 'hypervisor=container\n'
else
  printf 'hypervisor=host\n'
fi
if [ "$(id -u)" = 0 ]; then printf 'admin=root\n'
elif [ -x /usr/bin/sudo ] && /usr/bin/sudo -n true 2>/dev/null; then printf 'admin=sudo\n'
fi
if [ -x /usr/bin/docker ]; then
  access=direct
  if version=$(mg_docker info --format '{{.ServerVersion}}' 2>/dev/null) && [ -n "$version" ] && mg_docker buildx version >/dev/null 2>&1; then
    printf 'access=direct\nversion=%s\n' "$version"
  elif [ -x /usr/bin/sudo ]; then
    access=sudo
    if version=$(mg_docker info --format '{{.ServerVersion}}' 2>/dev/null) && [ -n "$version" ] && mg_docker buildx version >/dev/null 2>&1; then
      printf 'access=sudo\nversion=%s\n' "$version"
    else printf 'access=blocked\n'; fi
  else printf 'access=blocked\n'; fi
elif command -v docker >/dev/null 2>&1 || [ -S /var/run/docker.sock ]; then
  printf 'access=blocked\n'
else
  if /usr/bin/dpkg-query -s docker.io docker-ce docker-ce-cli moby-engine podman-docker 2>/dev/null | grep -q '^Status: install ok installed'; then
    printf 'access=blocked\n'
  else printf 'access=missing\n'; fi
fi
`;

function kv(output: string) {
  return new Map(output.trim().split("\n").flatMap((line) => {
    const index = line.indexOf("=");
    return index > 0 ? [[line.slice(0, index), line.slice(index + 1)] as [string, string]] : [];
  }));
}

export async function deploymentReadiness(client: Client, host: string) {
  const fields = await inspectServer(client).catch(() => new Map<string, string>());
  const remote = kv(await execute(client, inspectDocker, [], 14).catch(() => ""));
  const architecture = fields.get("arch") ?? null;
  const supported = fields.get("id") === "ubuntu" && fields.get("version") === "24.04"
    && ["aarch64", "x86_64"].includes(architecture ?? "") && remote.get("hypervisor") === "host" && remote.get("systemd") === "systemd";
  const disk = fields.get("diskFreeKiB");
  const free = disk && /^\d+$/.test(disk) ? Number(disk) * 1024 : null;
  const availableBytes = Number.isSafeInteger(free) ? free : null;
  const git = /^git version [\d.]+/.test(fields.get("git") ?? "");
  const access = remote.get("access") as DockerAccess | "blocked" | "missing" | undefined;
  const docker = access === "direct" || access === "sudo" ? "ready" : access ?? "unknown";
  const admin = remote.get("admin");
  const usableSpace = availableBytes !== null && availableBytes >= deploymentMinDisk;
  const issues: DeploymentReadiness["issues"] = [];
  if (!supported) issues.push("unsupported-target");
  if (!git) issues.push("git-missing");
  if (availableBytes === null) issues.push("disk-unknown");
  else if (!usableSpace) issues.push("disk-insufficient");
  if (docker !== "ready") issues.push(`docker-${docker}`);
  const readiness: DeploymentReadiness = {
    host, supported, architecture, git, availableBytes, docker, dockerVersion: remote.get("version") ?? null,
    canInstall: supported && usableSpace && docker === "missing" && (admin === "root" || admin === "sudo"), issues,
  };
  return { readiness, access: access === "direct" || access === "sudo" ? access : null, sudo: admin === "sudo" };
}

export async function setupDocker(client: Client, host: string, log: Log) {
  const { readiness, sudo } = await deploymentReadiness(client, host);
  if (readiness.docker === "ready") return;
  if (!readiness.canInstall) throw new AppError("SETUP_NOT_ALLOWED", 409);
  await execute(client, String.raw`
    if [ "$1" = sudo ]; then
      admin() { /usr/bin/sudo -n "$@"; }
    else
      admin() { "$@"; }
    fi
    [ "$(cat /proc/1/comm)" = systemd ]
    ! systemd-detect-virt --container --quiet
    [ ! -S /var/run/docker.sock ] && ! command -v docker >/dev/null 2>&1
    admin /usr/bin/env DEBIAN_FRONTEND=noninteractive /usr/bin/apt-get -o DPkg::Lock::Timeout=20 update
    admin /usr/bin/env DEBIAN_FRONTEND=noninteractive /usr/bin/apt-get -o DPkg::Lock::Timeout=20 --no-remove --no-install-recommends --assume-yes install docker.io docker-buildx
    admin /usr/bin/systemctl start docker
  `, [sudo ? "sudo" : "root"], 420, log);
  if ((await deploymentReadiness(client, host)).readiness.docker !== "ready") throw new AppError("DEPLOY_NOT_READY", 409);
}

export async function readPublicGitHubHead(client: Client, source: Source) {
  if (!/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/.test(source.repository) || !/^[A-Za-z\d_.\/-]{1,160}$/.test(source.branch)) {
    throw new AppError("DEPLOY_INPUT", 400);
  }
  const ref = `refs/heads/${source.branch}`;
  let output: string;
  try {
    output = await execute(client, String.raw`
      unset GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_ASKPASS SSH_ASKPASS
      export HOME=/nonexistent XDG_CONFIG_HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
      code=0
      /usr/bin/git -c credential.helper= -c http.followRedirects=false ls-remote --exit-code --refs -- "$1" "$2" || code=$?
      [ "$code" = 0 ] || [ "$code" = 2 ]
    `, [source.repository + ".git", ref], 13);
  } catch (error) {
    if (error instanceof AppError && error.code === "DISCONNECTED") throw error;
    throw new AppError("SOURCE_UNREACHABLE", 502);
  }
  const [commit, name] = output.trim().split("\t");
  if (!safeHash.test(commit) || name !== ref) throw new AppError("SOURCE_NOT_FOUND", 422);
  return commit;
}

const sourceCheckout = takePaths + String.raw`
[ "$(realpath -e -- "$HOME")" = "$HOME" ]
for dir in "$base" "$apps" "$projectdir"; do private_dir "$dir"; done
mkdir -m 700 -- "$job"
mkdir -m 700 -- "$src"
cd "$src"
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_SSH_COMMAND GIT_SSH
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1
git_clean() { /usr/bin/git -c core.hooksPath=/dev/null -c protocol.file.allow=never -c http.followRedirects=false "$@"; }
git_clean init --quiet
git_clean fetch --no-tags --depth=1 -- "$4" "$5"
[ "$(git_clean rev-parse FETCH_HEAD)" = "$5" ]
git_clean checkout --quiet --detach FETCH_HEAD
git_clean show --no-patch --format='%H' HEAD
`;

export function dockerfile(preset: DeploySettings["preset"]) {
  const build = preset === "next" ? "RUN npm run build" : "RUN npm run build --if-present";
  // A regular Next server can still need its TypeScript config and associated tooling at startup.
  const prune = preset === "node" ? "RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund" : "";
  const start = preset === "next"
    ? 'CMD ["node","node_modules/next/dist/bin/next","start","--hostname","0.0.0.0"]'
    : 'CMD ["npm","start"]';
  return `FROM ${recipeImage} AS builder
WORKDIR /app
RUN chown node:node /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV npm_config_engine_strict=true
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --chown=node:node . .
${build}
${prune}
FROM ${recipeImage}
WORKDIR /app
RUN install -d -o node -g node -m 0750 /data
COPY --from=builder --chown=node:node /app /app
USER node
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOST=0.0.0.0 HOSTNAME=0.0.0.0 MUGAMBO_DATA_DIR=/data
${start}
`;
}

const managedIgnore = [".git", "**/.git", "node_modules", "**/node_modules", ".next", "**/.next", ".env*", "**/.env*", ".npmrc", "**/.npmrc"].join("\n") + "\n";
const builder = takePaths + dockerShell + String.raw`
for dir in "$base" "$apps" "$projectdir" "$job" "$src"; do
  [ -d "$dir" ]; [ ! -L "$dir" ]; [ "$(realpath -e -- "$dir")" = "$dir" ]
done
context="$src"
if [ -n "$4" ]; then context="$src/$4"; fi
[ "$(realpath -e -- "$context")" = "$context" ] && [ -d "$context" ]
for name in package.json package-lock.json; do [ -f "$context/$name" ] && [ ! -L "$context/$name" ]; done
( set -C; printf '%s' "$5" > "$job/Build.Dockerfile"; printf '%s' "$6" > "$job/Build.Dockerfile.dockerignore" )
export DOCKER_BUILDKIT=1
if [ "$access" = sudo ]; then
  /usr/bin/sudo -n /usr/bin/env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_CONFIG DOCKER_BUILDKIT=1 /usr/bin/docker --host unix:///var/run/docker.sock build --progress=plain --label "mugambo.release=$release" --file "$job/Build.Dockerfile" --tag "$image" "$context"
else
  mg_docker build --progress=plain --label "mugambo.release=$release" --file "$job/Build.Dockerfile" --tag "$image" "$context"
fi
`;

const managedContainer = takePaths + dockerShell + String.raw`
container_owned() {
  [ "$(mg_docker container inspect --format '{{ index .Config.Labels "mugambo.release" }}' "$container" 2>/dev/null)" = "$release" ]
}
assert_owned() { container_owned && [ "$(mg_docker container inspect --format '{{ index .Config.Labels "mugambo.project" }}' "$container")" = "$project" ]; }
`;
const candidate = managedContainer + String.raw`
[ "$(realpath -e -- "$job")" = "$job" ] && [ ! -L "$job" ]
[ "$(mg_docker image inspect --format '{{ index .Config.Labels "mugambo.release" }}' "$image")" = "$release" ]
if ! mg_docker network inspect "$network" >/dev/null 2>&1; then
  mg_docker network create --driver bridge --label "mugambo.project=$project" "$network" >/dev/null
fi
[ "$(mg_docker network inspect --format '{{index .Labels "mugambo.project"}}:{{.Driver}}' "$network")" = "$project:bridge" ]
if ! mg_docker volume inspect "$volume" >/dev/null 2>&1; then
  mg_docker volume create --label "mugambo.project=$project" "$volume" >/dev/null
fi
[ "$(mg_docker volume inspect --format '{{index .Labels "mugambo.project"}}:{{.Driver}}' "$volume")" = "$project:local" ]
envfile="$(mktemp "$job/runtime.XXXXXXXX")"
trap 'rm -f -- "$envfile"' EXIT HUP INT TERM
cat > "$envfile"
mg_docker run --detach --name "$container" --network "$network" \
  --label "mugambo.project=$project" --label "mugambo.release=$release" \
  --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --init \
  --pids-limit 256 --log-driver local --log-opt max-size=5m --log-opt max-file=2 \
  --mount "type=volume,source=$volume,target=/data" --env-file "$envfile" --env "PORT=$4" "$image"
`;

export class DeploymentTarget {
  readonly client: Client;
  readonly access: DockerAccess;
  readonly context: DeployContext;
  constructor(client: Client, access: DockerAccess, context: DeployContext) {
    this.client = client;
    this.access = access;
    this.context = { project: checkedId(context.project), release: checkedId(context.release) };
  }

  private args(...extra: string[]) {
    return [this.context.project, this.context.release, this.access, ...extra];
  }

  async fetch(settings: DeploySettings, commit: string, log: Log) {
    if (!safeHash.test(commit) || !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/.test(settings.repository)) throw new AppError("DEPLOY_INPUT", 400);
    await execute(this.client, sourceCheckout, this.args(settings.repository + ".git", commit), 90, log);
  }

  async build(settings: DeploySettings, log: Log) {
    if (settings.directory && !/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z\d_@./-]+$/.test(settings.directory)) throw new AppError("DEPLOY_INPUT", 400);
    await execute(this.client, builder, this.args(settings.directory, dockerfile(settings.preset), managedIgnore), 480, log);
    const image = (await execute(this.client, takePaths + dockerShell + String.raw`mg_docker image inspect --format '{{.Id}}' "$image"`, this.args(), 12)).trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new AppError("REMOTE_MUTATION_FAILED", 502);
    return image;
  }

  async start(port: number, env: EnvInput[], log: Log) {
    const input = env.map(({ name, value }) => `${name}=${value}\n`).join("");
    await execute(this.client, candidate, this.args(String(port)), 40, log, input);
  }

  async address() {
    const value = kv(await execute(this.client, managedContainer + String.raw`
      assert_owned
      printf 'running=%s\n' "$(mg_docker container inspect --format '{{.State.Running}}' "$container")"
      [ "$(mg_docker container inspect --format '{{len .NetworkSettings.Networks}}' "$container")" = 1 ]
      [ "$(mg_docker container inspect --format '{{.HostConfig.NetworkMode}}' "$container")" = "$network" ]
      printf 'address=%s\n' "$(mg_docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$container")"
    `, this.args(), 12));
    const address = value.get("address");
    if (value.get("running") !== "true" || !address || !ipaddr.IPv4.isValidFourPartDecimal(address) || ipaddr.IPv4.parse(address).range() !== "private") {
      throw new AppError("PREVIEW_UNAVAILABLE", 503);
    }
    return address;
  }

  async logs(log: Log) {
    await execute(this.client, managedContainer + String.raw`assert_owned; mg_docker logs --tail 160 "$container"`, this.args(), 15, log);
  }

  async keepRunning() {
    await execute(this.client, managedContainer + String.raw`assert_owned; mg_docker update --restart unless-stopped "$container" >/dev/null`, this.args(), 12);
  }

  async remove() {
    await execute(this.client, managedContainer + String.raw`
      if assert_owned; then mg_docker container rm --force "$container" >/dev/null; fi
    `, this.args(), 20);
  }
}

export function forwardManaged(client: Client, address: string, port: number) {
  if (!ipaddr.IPv4.isValidFourPartDecimal(address) || ipaddr.IPv4.parse(address).range() !== "private" || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new AppError("PREVIEW_UNAVAILABLE", 503);
  }
  return new Promise<ClientChannel>((resolve, reject) => {
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; reject(new AppError("PREVIEW_UNAVAILABLE", 503)); }, 3500);
    timeout.unref();
    client.forwardOut("127.0.0.1", 0, address, port, (error, channel) => {
      clearTimeout(timeout);
      if (timedOut) { channel?.destroy(); return; }
      if (error) reject(new AppError("PREVIEW_UNAVAILABLE", 503));
      else { channel.on("error", () => {}); resolve(channel); }
    });
  });
}

export async function healthStatus(client: Client, address: string, port: number, path: string) {
  const socket = await forwardManaged(client, address, port);
  return new Promise<number>((resolve, reject) => {
    const req = request({ port, host: "127.0.0.1", method: "GET", path, createConnection: () => socket, headers: { Connection: "close" } });
    const timeout = setTimeout(() => req.destroy(new Error("Health check deadline")), 3000);
    timeout.unref();
    req.on("response", (res) => { clearTimeout(timeout); resolve(res.statusCode ?? 0); res.destroy(); socket.destroy(); });
    req.on("error", () => { clearTimeout(timeout); socket.destroy(); reject(new AppError("HEALTH_FAILED", 422)); });
    req.end();
  });
}
