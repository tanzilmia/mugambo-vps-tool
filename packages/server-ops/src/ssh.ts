import { createHash } from "node:crypto";
import ssh2, { type Client, type ConnectConfig } from "ssh2";
import { AppError, type Target } from "@mugambo/shared";

export function hostFingerprint(key: Buffer) {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

function sshError(error?: Error & { code?: string; level?: string }) {
  if (error?.code === "ETIMEDOUT" || error?.level === "client-timeout") return new AppError("SSH_TIMEOUT", 504);
  if (error?.level === "client-socket" || ["ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ECONNREFUSED", "ECONNRESET"].includes(error?.code ?? "")) {
    return new AppError("TARGET_UNREACHABLE", 502);
  }
  return new AppError("SSH_PROTOCOL", 502);
}

function options(target: Target, address: string): ConnectConfig {
  return {
    host: address,
    port: target.port,
    username: target.username,
    readyTimeout: 8000,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 2,
    algorithms: { serverHostKey: ["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "rsa-sha2-512", "rsa-sha2-256"] },
  };
}

export function probeHost(target: Target, address: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    let offered: string | undefined;
    client.on("error", (error) => {
      if (offered) resolve(offered);
      else reject(sshError(error));
      client.destroy();
    });
    client.once("close", () => {
      if (offered) resolve(offered);
      else reject(sshError());
    });
    client.connect({
      ...options(target, address),
      hostVerifier: (key: Buffer) => {
        offered = hostFingerprint(key);
        return false; // Deliberately stop key exchange. No user authentication runs on this socket.
      },
      authHandler: () => false,
    });
  });
}

export function connectVerified(target: Target, address: string, expected: string, suppliedPassword: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    let tried = false;
    let ready = false;
    let changed = false;

    const fail = (error: AppError) => {
      suppliedPassword = "";
      reject(error);
    };

    client.on("error", (error: Error & { level?: string }) => {
      if (ready) return; // The close listener on the session will clear the connection.
      if (changed) fail(new AppError("HOST_KEY_CHANGED", 409));
      else if (error.level === "client-authentication") fail(new AppError(tried ? "AUTH_FAILED" : "AUTH_UNSUPPORTED", 401));
      else fail(sshError(error));
      client.destroy();
    });
    client.once("close", () => {
      if (!ready) fail(changed ? new AppError("HOST_KEY_CHANGED", 409) : sshError());
    });
    client.once("ready", () => {
      suppliedPassword = "";
      ready = true;
      resolve(client);
    });
    client.connect({
      ...options(target, address),
      hostVerifier: (key: Buffer) => {
        changed = hostFingerprint(key) !== expected;
        return !changed;
      },
      authHandler: (methods, partial, next) => {
        if (methods === null) next("none");
        else if (partial) {
          fail(new AppError("AUTH_UNSUPPORTED", 401));
          return false;
        } else if (!tried && methods.includes("password")) {
          tried = true;
          next({ type: "password", username: target.username, password: suppliedPassword });
          suppliedPassword = "";
        } else return false;
      },
    });
  });
}
