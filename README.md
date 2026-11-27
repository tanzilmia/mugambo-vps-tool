# Mugambo Server Toolkit

Mugambo is a local, visual control panel for a Linux server. One owner can verify a server’s identity, connect over SSH, check readiness, and manage files in a dedicated workspace. On a supported Ubuntu VM or VPS, **Deploy** can build a public GitHub Next.js or Node.js app and open a private local preview.

## Start with the local test server

You need Docker Desktop running, Node **24.22.1** and pnpm **11.0.5**. Use `nvm use` if you manage Node with nvm. If needed, install the pinned pnpm with `npm install --global pnpm@11.0.5`.

From this checkout:

```sh
pnpm install --frozen-lockfile
pnpm fixture:init
pnpm fixture:up
pnpm fixture:fingerprint
pnpm dev
```

1. Open the **private local owner link** printed by `pnpm dev` in your browser. Keep that link private. The regular dashboard address is [127.0.0.1:3030](http://127.0.0.1:3030).
2. Enter **127.0.0.1** as the server address, **mugambo** as the SSH username, and **2222** as the SSH port under **Advanced settings**.
3. Click **Check server fingerprint**. Compare the **SHA256** value shown in Mugambo with the value printed by `pnpm fixture:fingerprint`. Confirm only if they match. Enter the value of `MUGAMBO_FIXTURE_PASSWORD` from your local `.env` file and click **Connect server**.
4. In **Server overview**, check the Ubuntu and workspace results. Docker is deliberately absent from this fixture. Click **Manage files**, upload a small file, and refresh the browser. Find the saved file and click **Download** next to it.

For a production-mode local build, use `pnpm build` followed by `pnpm start`. The web and API both listen on IPv4 loopback. Do not put this milestone behind a public listener.

## Deploy and run an app

Connect to a supported Ubuntu 24.04 VM or VPS with SSH, then open **Deploy**. If Docker is missing and your account already has admin access, review the setup before applying it. Once ready, inspect a public npm-based GitHub repository, review the exact commit, deploy it, and choose **Open preview** after the health check passes. The file-management fixture above cannot deploy apps. See the [deployment walkthrough and validation commands](docs/deployment.md).

## Verify

```sh
pnpm check
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:browser
```

- `pnpm check` runs TypeScript, the default tests, and the production build. Some tests start short-lived loopback listeners. No Docker is required for this command.
- `pnpm test:integration` uses the real Ubuntu fixture and covers SSH errors, SFTP uploads and downloads, path confinement, an interrupted transfer, and reconnect.
- `pnpm test:browser` starts its own dashboard and API on local ports 3040 and 3041 and exercises the same fixture. It tests a real upload, browser reload, and a download with identical SHA-256 bytes. Trace, video and failure screenshots are disabled so sign-in inputs aren’t captured.
- After `pnpm build`, run `MUGAMBO_BROWSER_PRODUCTION=1 pnpm test:browser` to verify the production startup path instead of development mode.

### Target matrix

| Target | M0–M1 | Deploy, DNS and HTTPS |
| --- | --- | --- |
| Ubuntu 24.04 arm64 container, Docker Desktop on Apple Silicon | Verified locally | Not a deployment, DNS or TLS target |
| Ubuntu 24.04 amd64 | CI is configured for amd64. Not verified in this local run. | Not verified |
| Ubuntu 24.04 arm64 VM with Docker Engine and Buildx | Verified locally | M2 deploy and preview verified on a local VM. Public DNS and TLS are M3. |
| Public VPS | Not verified in this local run | Docker setup, deploy and preview were tested on a real local VM, not a public VPS. |

## Fixture, troubleshooting and removal

- `pnpm fixture:down` stops the fixture without removing its files or SSH key. `pnpm fixture:up` starts it again. To intentionally erase **all fixture files and its host key**, run `docker compose down --volumes` and then `pnpm fixture:up`. A reset will cause Mugambo to report a changed fingerprint if it has a previous pin.
- If the fingerprint changes, stop. Check it independently in your VPS provider’s console or with `pnpm fixture:fingerprint` for the test container. For an intentional reset, use the verified replacement flow in Mugambo. It saves the new pin only after successful SSH authentication.
- If the fixture is unreachable, confirm Docker Desktop is running, check `docker compose ps`, and confirm port **2222** is free. For other local test targets, add the **exact** IP and port to `MUGAMBO_TEST_TARGETS` and restart the dashboard.
- A managed workspace lives at `~/.mugambo/workspace` on the **server**. If it’s missing on a non-fixture server, Mugambo can create it for the connected SSH user. The app won’t browse the rest of the account’s home directory. Use an account with an ordinary Unix home directory and SFTP access.
- Stop Mugambo with Ctrl+C. To update, pull the new version, install with the lockfile, and restart. Keep the ignored local `.mugambo` directory if you want your verified server pins. Removing the checkout or local database does not delete a real server’s workspace. Access files independently via SFTP after uninstalling. Only the explicit fixture volume removal above deletes fixture data.

See [architecture and security model](docs/architecture.md), the [product requirements](Mugambo-Product-Requirements.md), and [contributing](CONTRIBUTING.md). A project license has not been selected. Confirm it before a public release.
