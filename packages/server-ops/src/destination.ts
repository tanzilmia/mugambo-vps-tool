import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { AppError, type Target } from "@mugambo/shared";

const namePattern = /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i;
const neverConnect = new Set(["168.63.129.16", "fd00:ec2::254"]);

export function parseTarget(value: unknown): Target {
  if (!value || typeof value !== "object") throw new AppError("BAD_REQUEST", 400);
  const { host, port, username } = value as Record<string, unknown>;
  if (typeof host !== "string" || typeof username !== "string" || typeof port !== "number"
    || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-z_][a-z\d_.-]{0,63}$/i.test(username)) {
    throw new AppError("BAD_REQUEST", 400);
  }
  const clean = host.trim().toLowerCase().replace(/^\[([^\]]+)\]$/, "$1").replace(/\.$/, "");
  if (!isIP(clean) && (!namePattern.test(clean) || /^[\d.]+$/.test(clean))) throw new AppError("BAD_REQUEST", 400);
  return { host: isIP(clean) ? ipaddr.parse(clean).toString() : clean, port, username };
}

function addressPolicy(address: string) {
  if (!isIP(address) || address.includes("%")) throw new AppError("TARGET_DENIED", 403);
  const ip = ipaddr.process(address);
  const canonical = ip.toString();
  const range = ip.range();
  const isGlobal = range === "unicast"
    && (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 0xe0) === 0x20);
  return {
    canonical,
    global: !neverConnect.has(canonical) && isGlobal,
    local: !neverConnect.has(canonical) && ["loopback", "private", "uniqueLocal"].includes(range),
  };
}

function endpoint(address: string, port: number) {
  return `${address}/${port}`;
}

export function parseTestTargets(raw: string | undefined): Set<string> {
  const allowed = new Set<string>();
  for (const entry of (raw ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(entry);
    if (!match) throw new Error("MUGAMBO_TEST_TARGETS must contain exact IPv4:port or [IPv6]:port entries.");
    const port = Number(match[3]);
    const address = addressPolicy(match[1] ?? match[2]);
    if (!address.local || port < 1 || port > 65535) {
      throw new Error("MUGAMBO_TEST_TARGETS only accepts eligible local/LAN endpoints.");
    }
    allowed.add(endpoint(address.canonical, port));
  }
  return allowed;
}

type ResolveHost = (host: string) => Promise<{ address: string }[]>;

export async function resolveTarget(target: Target, testTargets: ReadonlySet<string>, resolve: ResolveHost = (host) => lookup(host, { all: true })) {
  let addresses: { address: string }[];
  let timer: NodeJS.Timeout | undefined;
  try {
    addresses = isIP(target.host) ? [{ address: target.host }] : await Promise.race([
      resolve(target.host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AppError("SSH_TIMEOUT", 504)), 5000);
        timer.unref();
      }),
    ]);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("TARGET_UNREACHABLE", 502);
  } finally {
    clearTimeout(timer);
  }
  if (!addresses.length) throw new AppError("TARGET_UNREACHABLE", 502);
  const validated = addresses.map(({ address }) => addressPolicy(address));
  if (validated.some((ip) => !ip.global && !(ip.local && testTargets.has(endpoint(ip.canonical, target.port))))) {
    throw new AppError("TARGET_DENIED", 403);
  }
  // Dial a numeric address, not a hostname that could resolve differently in the SSH client.
  return validated[0].canonical;
}
