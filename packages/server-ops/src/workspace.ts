import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Client, SFTPWrapper, Stats } from "ssh2";
import { AppError, limits, type FileListing } from "@mugambo/shared";

const uploadPrefix = ".mugambo-upload-";
const invalidName = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff/\\\ufffd]/u;
const ownerDirectory = 0o700;

export function parsePath(input: unknown): string[] {
  if (typeof input !== "string" || Buffer.byteLength(input) > 1024) throw new AppError("PATH_DENIED", 400);
  const parts = input === "" ? [] : input.split("/");
  for (const name of parts) checkName(name);
  if (parts.length > 20) throw new AppError("PATH_DENIED", 400);
  return parts;
}

function checkName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !name || name === "." || name === ".." || invalidName.test(name)
    || name.startsWith(uploadPrefix) || Buffer.byteLength(name) > 255) {
    throw new AppError("PATH_DENIED", 400);
  }
}

function sftpError(err: unknown) {
  if (err instanceof AppError) return err;
  const code = (err as { code?: number } | null)?.code;
  if (code === 2) return new AppError("NOT_FOUND", 404);
  if (code === 3) return new AppError("WORKSPACE_DENIED", 403);
  return new AppError("FILE_OPERATION_FAILED", 502);
}

function call<T>(run: (callback: (err: Error | undefined | null, value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => run((err, value) => err ? reject(err) : resolve(value)));
}

function done(run: (callback: (err?: Error | null) => void) => void) {
  return new Promise<void>((resolve, reject) => run((err) => err ? reject(err) : resolve()));
}

function validHome(home: string | undefined) {
  return !!home && home.startsWith("/") && home !== "/" && posix.normalize(home) === home && !home.endsWith("/")
    && home.split("/").slice(1).every((part) => part && !invalidName.test(part));
}

function restrictSize(maximum: number) {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      callback(size > maximum ? new AppError("FILE_TOO_LARGE", 413) : null, chunk);
    },
  });
}

export class Workspace {
  readonly sftp: SFTPWrapper;
  readonly home: string;
  readonly uid: number;
  readonly maximum: number;

  constructor(sftp: SFTPWrapper, home: string, uid: number, maximum: number) {
    this.sftp = sftp;
    this.home = home;
    this.uid = uid;
    this.maximum = maximum;
  }

  static async from(client: Client, fields: Map<string, string>, maximum: number) {
    const home = fields.get("home");
    const uid = fields.get("uid");
    if (!home || !validHome(home) || !uid || !/^\d{1,10}$/.test(uid) || Number(uid) > 4294967295) {
      throw new AppError("WORKSPACE_DENIED", 403);
    }
    try {
      const sftp = await call<SFTPWrapper>((cb) => client.sftp(cb));
      sftp.on("error", () => { /* Each in-flight request handles its own failure. */ });
      return new Workspace(sftp, home, Number(uid), maximum);
    } catch {
      throw new AppError("WORKSPACE_DENIED", 403);
    }
  }

  get root() {
    return `${this.home}/.mugambo/workspace`;
  }

  private async stat(path: string) {
    try {
      return await call<Stats>((cb) => this.sftp.lstat(path, cb));
    } catch (error) {
      throw sftpError(error);
    }
  }

  private async maybeStat(path: string) {
    try {
      return await this.stat(path);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }

  private async safeDirectory(path: string, own: boolean, missing?: "WORKSPACE_MISSING") {
    const stats = await this.maybeStat(path);
    if (!stats && missing) throw new AppError(missing, 404);
    if (!stats) throw new AppError("NOT_FOUND", 404);
    // Never follow a symlink. No traversed directory may be writable by a different UID
    // through group/other mode bits. Managed directories must belong to the SSH user.
    if (!stats.isDirectory() || stats.isSymbolicLink() || stats.mode == null || (stats.mode & 0o022)
      || (own ? stats.uid !== this.uid || (stats.mode & ownerDirectory) !== ownerDirectory : stats.uid !== 0 && stats.uid !== this.uid)) {
      throw new AppError(own ? "PATH_DENIED" : "WORKSPACE_DENIED", 403);
    }
  }

  private async homeParents() {
    let path = "/";
    await this.safeDirectory(path, false);
    for (const segment of this.home.slice(1).split("/")) {
      path = posix.join(path, segment);
      await this.safeDirectory(path, false);
    }
  }

  private async directory(components: string[]) {
    await this.homeParents();
    let path = `${this.home}/.mugambo`;
    await this.safeDirectory(path, true, "WORKSPACE_MISSING");
    path += "/workspace";
    await this.safeDirectory(path, true, "WORKSPACE_MISSING");
    for (const segment of components) {
      path += `/${segment}`;
      await this.safeDirectory(path, true);
    }
    const resolved = await call<string>((cb) => this.sftp.realpath(path, cb));
    if (resolved !== path) throw new AppError("PATH_DENIED", 403);
    return path;
  }

  async readiness() {
    try {
      const path = await this.directory([]);
      const handle = await call<Buffer>((cb) => this.sftp.opendir(path, cb));
      await done((cb) => this.sftp.close(handle, cb));
      return "ready" as const;
    } catch (error) {
      if (error instanceof AppError && error.code === "WORKSPACE_MISSING") return "missing" as const;
      return "denied" as const;
    }
  }

  async initialize() {
    await this.homeParents();
    for (const path of [`${this.home}/.mugambo`, this.root]) {
      if (!(await this.maybeStat(path))) {
        await done((cb) => this.sftp.mkdir(path, { mode: 0o700 }, cb));
      }
      await this.safeDirectory(path, true);
    }
    await this.directory([]);
  }

  async list(raw: unknown): Promise<FileListing> {
    const path = parsePath(raw);
    const remote = await this.directory(path);
    const handle = await call<Buffer>((cb) => this.sftp.opendir(remote, cb));
    const entries: FileListing["entries"] = [];
    let count = 0;
    try {
      for (;;) {
        const batch = await call<false | { filename: string; attrs: Stats }[]>((cb) => this.sftp.readdir(handle, cb))
          .catch((error) => { if (error.code === 1) return false as const; throw error; });
        if (batch === false) break;
        for (const { filename: name, attrs } of batch) {
          if (name === "." || name === "..") continue;
          if (++count > limits.maxEntries) throw new AppError("FILE_LIMIT", 413);
          const mtime = attrs.mtime ? new Date(attrs.mtime * 1000) : null;
          try { checkName(name); } catch { continue; }
          entries.push({
            name, type: attrs.isDirectory() ? "folder" : attrs.isFile() ? "file" : "unsupported", size: attrs.isFile() ? attrs.size : 0,
            modifiedAt: mtime && Number.isFinite(mtime.valueOf()) ? mtime.toISOString() : null,
          });
        }
      }
    } finally {
      await done((cb) => this.sftp.close(handle, cb)).catch(() => {});
    }
    return {
      path: path.join("/"),
      entries: entries.sort((a, b) => Number(b.type === "folder") - Number(a.type === "folder") || a.name.localeCompare(b.name)),
    };
  }

  async mkdir(raw: unknown, name: unknown) {
    checkName(name);
    const parent = await this.directory(parsePath(raw));
    const path = `${parent}/${name}`;
    if (await this.maybeStat(path)) throw new AppError("ALREADY_EXISTS", 409);
    await done((cb) => this.sftp.mkdir(path, { mode: 0o700 }, cb));
  }

  async rename(raw: unknown, name: unknown, newName: unknown) {
    checkName(name);
    checkName(newName);
    const parts = parsePath(raw);
    const parent = await this.directory(parts);
    const source = `${parent}/${name}`;
    const dest = `${parent}/${newName}`;
    const stats = await this.stat(source);
    if (!stats.isFile() && !stats.isDirectory()) throw new AppError("PATH_DENIED", 403);
    if (source === dest) return;
    if (await this.maybeStat(dest)) throw new AppError("ALREADY_EXISTS", 409);
    if ((await this.directory(parts)) !== parent) throw new AppError("PATH_DENIED", 403);
    await done((cb) => this.sftp.rename(source, dest, cb));
  }

  async remove(raw: unknown, name: unknown, expectedType: unknown) {
    checkName(name);
    if (expectedType !== "file" && expectedType !== "folder") throw new AppError("BAD_REQUEST", 400);
    const parts = parsePath(raw);
    const parent = await this.directory(parts);
    const path = `${parent}/${name}`;
    const stats = await this.stat(path);
    if (expectedType === "file" && stats.isFile()) await done((cb) => this.sftp.unlink(path, cb));
    else if (expectedType === "folder" && stats.isDirectory()) {
      const contents = await this.list([...parts, name].join("/"));
      if (contents.entries.length) throw new AppError("NOT_EMPTY", 409);
      try { await done((cb) => this.sftp.rmdir(path, cb)); } catch (error) { throw sftpError(error); }
    } else throw new AppError("PATH_DENIED", 403);
  }

  async upload(raw: unknown, name: unknown, input: Readable, signal: AbortSignal) {
    checkName(name);
    const parts = parsePath(raw);
    const parent = await this.directory(parts);
    const target = `${parent}/${name}`;
    if (await this.maybeStat(target)) throw new AppError("ALREADY_EXISTS", 409);
    const temporary = `${parent}/${uploadPrefix}${randomBytes(16).toString("hex")}`;
    let created = false;
    try {
      const handle = await call<Buffer>((cb) => this.sftp.open(temporary, "wx", { mode: 0o600 }, cb));
      created = true;
      const stream = this.sftp.createWriteStream(temporary, { handle, autoClose: false });
      try {
        await pipeline(input, restrictSize(this.maximum), stream, { signal });
      } catch (error) {
        await done((cb) => this.sftp.close(handle, cb)).catch(() => {});
        throw error;
      }
      await done((cb) => this.sftp.close(handle, cb));
      if (signal.aborted) throw new AppError("TRANSFER_INTERRUPTED", 408);
      if ((await this.directory(parts)) !== parent) throw new AppError("PATH_DENIED", 403);
      if (await this.maybeStat(target)) throw new AppError("ALREADY_EXISTS", 409);
      if (signal.aborted) throw new AppError("TRANSFER_INTERRUPTED", 408);
      await done((cb) => this.sftp.rename(temporary, target, cb));
      created = false;
    } catch (error) {
      throw signal.aborted ? new AppError("TRANSFER_INTERRUPTED", 408) : sftpError(error);
    } finally {
      if (created) {
        // Only clean up in a revalidated parent. Never follow a replaced parent directory.
        await this.directory(parts).then(() => done((cb) => this.sftp.unlink(temporary, cb))).catch(() => {});
      }
    }
  }

  async download(raw: unknown, name: unknown): Promise<Readable> {
    checkName(name);
    const parent = await this.directory(parsePath(raw));
    const path = `${parent}/${name}`;
    if (!(await this.stat(path)).isFile()) throw new AppError("PATH_DENIED", 403);
    const handle = await call<Buffer>((cb) => this.sftp.open(path, "r", cb));
    let source: Readable;
    try {
      const stats = await call<Stats>((cb) => this.sftp.fstat(handle, cb));
      if (!stats.isFile()) throw new AppError("PATH_DENIED", 403);
      if (stats.size > this.maximum) throw new AppError("FILE_TOO_LARGE", 413);
      source = this.sftp.createReadStream(path, { handle, autoClose: true, end: this.maximum });
    } catch (error) {
      await done((cb) => this.sftp.close(handle, cb)).catch(() => {});
      throw error;
    }
    const output = restrictSize(this.maximum);
    void pipeline(source, output).catch(() => {});
    return output;
  }
}

export { sftpError };
