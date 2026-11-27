import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Client } from "ssh2";
import { AppError, type SavedTarget, type Target } from "@mugambo/shared";
import type { Workspace } from "@mugambo/server-ops";

const cookieName = "mugambo_owner";
const ownerLimit = 8 * 60 * 60 * 1000;
const connectionIdle = 30 * 60 * 1000;
const token = () => randomBytes(32).toString("base64url");

export function equalSecret(left: string, right: string) {
  const hash = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(hash(left), hash(right));
}

export type Connection = { client: Client; target: SavedTarget; workspace: Workspace | null; touchedAt: number };
export type Challenge = { token: string; target: Target; fingerprint: string; previous: string | null; expires: number };
export type Owner = {
  id: string;
  csrf: string;
  expires: number;
  connection: Connection | null;
  challenge: Challenge | null;
  busy: boolean;
  readers: Set<() => void>;
};

export function dropConnection(owner: Owner) {
  const connection = owner.connection;
  owner.connection = null;
  owner.challenge = null;
  connection?.client.destroy();
}

export function ownerStore(key: string) {
  let owner: Owner | null = null;
  function reap() {
    if (!owner) return;
    if (owner.expires <= Date.now()) {
      dropConnection(owner);
      owner = null;
      return;
    }
    if (owner.connection && !owner.busy && Date.now() - owner.connection.touchedAt >= connectionIdle) dropConnection(owner);
    if (owner.challenge && owner.challenge.expires <= Date.now()) owner.challenge = null;
  }

  const timer = setInterval(reap, 15_000);
  timer.unref();
  return {
    create(supplied: unknown) {
      if (typeof supplied !== "string" || !equalSecret(key, supplied)) throw new AppError("OWNER_KEY_INVALID", 401);
      if (owner?.busy) throw new AppError("BUSY", 409);
      if (owner) dropConnection(owner);
      owner = { id: token(), csrf: token(), expires: Date.now() + ownerLimit, connection: null, challenge: null, busy: false, readers: new Set() };
      return owner;
    },
    valid(candidate: Owner) {
      return candidate === owner && candidate.expires > Date.now();
    },
    get(cookie: string | undefined) {
      reap();
      const id = cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
      if (!owner || !id || !equalSecret(owner.id, id)) throw new AppError("OWNER_REQUIRED", 401);
      return owner;
    },
    cookie(owner: Owner) {
      return `${cookieName}=${owner.id}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${ownerLimit / 1000}`;
    },
    close() {
      clearInterval(timer);
      if (owner) dropConnection(owner);
      owner = null;
    },
  };
}

export function claim(owner: Owner) {
  if (owner.busy) throw new AppError("BUSY", 409);
  owner.busy = true;
  return releaseSlot(owner);
}

function releaseSlot(owner: Owner) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = owner.readers.values().next().value;
    if (next) next();
    else owner.busy = false;
  };
}

export async function claimRead(owner: Owner) {
  if (!owner.busy) return claim(owner);
  if (owner.readers.size >= 6) throw new AppError("BUSY", 409);
  return new Promise<() => void>((resolve, reject) => {
    const grant = () => {
      clearTimeout(timer);
      owner.readers.delete(grant);
      resolve(releaseSlot(owner));
    };
    const timer = setTimeout(() => {
      owner.readers.delete(grant);
      reject(new AppError("BUSY", 409));
    }, 3000);
    timer.unref();
    owner.readers.add(grant);
  });
}

export async function exclusive<T>(owner: Owner, run: () => Promise<T>, read = false) {
  const release = read ? await claimRead(owner) : claim(owner);
  try { return await run(); } finally { release(); }
}
