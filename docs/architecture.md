# Local architecture and security model

The browser talks to the Next.js dashboard at `127.0.0.1:3030`. The local web listener streams same-origin `/api` requests to a Fastify process on `127.0.0.1:3031`. Only Fastify can ask `packages/server-ops` to open SSH connections. No browser endpoint accepts shell commands.

## Connection and storage

- The launcher displays a private local owner link. The dashboard exchanges its fragment for an in-memory session, clears the fragment and uses an HttpOnly, SameSite=Strict cookie. Browser mutations require the exact dashboard origin and a per-session CSRF token. The owner session lasts eight hours. Idle SSH connections close after 30 minutes and are not reopened automatically.
- Only a host, port, and username entered by the owner are considered. DNS answers are resolved and validated on both fingerprint inspection and login. SSH dials a validated numeric address. Special-use addresses and sensitive endpoint ranges are denied. Test opt-ins are exact IP and port pairs restricted to loopback or private LAN ranges. These opt-ins are unnecessary for a public VPS.
- The fingerprint probe aborts key exchange before user authentication. The owner compares the fingerprint with a trusted out-of-band source before submitting a password. Login checks that fingerprint again before authentication. SQLite stores the address, port, username, pinned fingerprint and last connection time. SSH authentication uses the password once and Mugambo does not save it. A reload retains the existing live session but a backend restart requires signing in again.
- The local owner key and control-plane files are intended for one trusted workstation account. Don’t expose the dashboard publicly, trust-forward its port or share the local link. SSH password authentication is the only sign-in method in M1.

## Remote workspace

Mugambo runs a fixed, read-only inspection command for OS, CPU architecture, memory, disk, Git and standard Docker Engine availability. It does not execute user-supplied commands. Missing evidence stays unverified. Disk is measured at the workspace filesystem if present, or the home filesystem otherwise. The fixture ships only OpenSSH/SFTP and Git. The dashboard and fixture have no Docker socket mount.

File operations use SFTP only. They accept a relative path inside a fixed workspace under the SSH account’s home directory. Each traversed directory is checked with SFTP `lstat` and canonical-path verification. The workspace and its descendants must belong to the SSH UID, grant the owner access, and not be writable by other users. Symlinks and unsupported file types cannot be opened, renamed or deleted. Folder deletion is non-recursive and needs an exact target confirmation in the dashboard. Existing names are never overwritten by an upload.

Uploads and downloads stream with a configurable cap, 25 MiB by default. An upload stages a private file and promotes it only after a completed transfer. An interrupted browser transfer cleans up the stage when SSH is still reachable. If power or the SSH transport is lost at the wrong moment, a reserved `.mugambo-upload-*` file may remain on disk, hidden from the dashboard and never published under the intended filename. A server owner can inspect it via SFTP and remove it after confirming no upload is running. Downloads are attachments with MIME sniffing disabled. Uploaded content never renders in the dashboard.

The connected account and SSH server are trusted. SFTP v3 does not provide a portable atomic no-follow path walk or expose hard-link counts. These checks protect the dashboard from traversal, pre-existing symlinks and writable-by-other-user directories. They are not an operating-system sandbox against root or a process running concurrently as the same Unix UID. Use a dedicated, unprivileged SSH account and do not run untrusted code as that account.

## Later milestones

M2 needs a real Ubuntu VM or disposable VPS with Docker Engine. Add reviewed provisioning, persisted job and event records, the Next.js and Node.js build presets, health-gated activation and an authenticated loopback preview. The local SSH fixture cannot prove those features. M3 adds verified public DNS/TLS, rollback, activity, Server Map, Doctor and usability testing.
