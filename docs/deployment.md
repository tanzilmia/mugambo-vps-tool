# Deploy a project with Mugambo

Use **Deploy** in the dashboard after connecting to an Ubuntu 24.04 VM or VPS you manage. The Docker Compose file fixture on port 2222 is only for SSH and files. Deploying does not require exposing a public app port or connecting a domain.

1. Connect with the server’s SSH password or private key. Compare the fingerprint with the one from your server console. Mugambo does not save your SSH credentials.
2. Check deployment readiness. If Docker is missing and your connection already has admin access, choose **Review Docker setup**. Review the install before selecting **Install Docker**. Mugambo uses the Ubuntu `docker.io` and `docker-buildx` packages. It does not remove existing packages, add users to the Docker group, change SSH policy, or replace an existing Docker installation. Starting Docker can create Docker’s normal network rules.
3. Select **New deployment**. Enter a public GitHub URL and branch, plus a relative app folder if the app is not at the root. Use **Inspect repository** to confirm the npm lockfile and preset.
4. Pick the internal app port and a health path returning HTTP 2xx. The app must bind to `0.0.0.0` in its container. Add any runtime environment variables your app needs. Values marked secret are hidden in the review and redacted from Mugambo’s logs.
5. Select **Review deployment** and compare the SSH target, exact Git commit, preset, network and persistent data location. Select **Deploy this commit** only for code you trust.
6. Follow the deployment stages or close the dashboard and come back to the same project. When the release is active, select **Open preview**. The preview is a short-lived local tab on this workstation, not a public URL. **Runtime logs** is separate from the deployment output.
7. **Review redeploy** resolves the latest commit for your branch. **Edit app settings** lets you change the port, health path, branch or runtime variables for the next release. A failed build or candidate does not replace the active release.

## Supported apps and caveats

- Both presets use Node **24.22.1** and npm from the pinned Docker base image. The app directory must contain a self-contained `package.json` and `package-lock.json`. Private repos, package-manager workspaces, custom Dockerfiles, Docker Compose input, arbitrary commands, and private npm registries are outside this milestone.
- The Node.js preset requires an npm `start` script and runs an optional npm `build` script. The Next.js preset requires the `next` production dependency and a `build` script that produces a normal `next start` deployment. Static export and custom standalone layouts are not managed here.
- The build does not receive runtime environment variables. Values deliberately compiled into browser assets cannot be kept secret. Use `/data` for durable app files. Project source is checked out separately under `~/.mugambo/deploys`. The File Manager’s `~/.mugambo/workspace` is separate from both.
- The healthy release and its candidate can run at the same time against the same named data volume during health checks. Avoid incompatible or destructive migrations at startup. Deploying or selecting an app version does not roll back persistent data.
- An existing working buildx installation and direct Docker access or already permitted noninteractive sudo are required. Admin-level Docker access is treated as trusted. Deploy only trusted projects. The forwarded preview accepts HTTP but does not forward cookies, authorization headers, or WebSocket upgrades.
- Public domains, certificate setup, and manual release rollback are still outside M2.

## Repeatable validation

Example source trees are available in [examples/deploy](../examples/deploy). You can push these to your own public GitHub repository if you want to exercise the full GitHub path. No publishing is needed to run the project or its unit tests.

The arm64 Ubuntu 24.04 VM smoke tests use [Cyclic’s Express example](https://github.com/cyclic-software/express-hello-world) on `main`, and [Vercel’s App Router example](https://github.com/vercel/examples/tree/main/cdn/custom-error-pages-app-dir) on `main` with `cdn/custom-error-pages-app-dir` as the app directory. Use port `3000` and health path `/` for both. These are public examples whose branches can change. The real test creates releases and volumes, so give it a disposable target.

Run `pnpm check`, then run the normal fixture integration and browser tests from the README. For the real deployment test use a disposable Ubuntu 24.04 VM or VPS and set these variables. Do not use the SSH fixture.

```sh
export MUGAMBO_M2_HOST=127.0.0.1
export MUGAMBO_M2_PORT=2232
export MUGAMBO_M2_USER=your-vm-user
export MUGAMBO_M2_KEY_FILE=/path/to/your-disposable-vm-private-key
export MUGAMBO_M2_FINGERPRINT=your-independently-verified-ssh-fingerprint
export MUGAMBO_M2_NODE_REPO=https://github.com/your-user/publish-node-example
export MUGAMBO_M2_NODE_HEALTH=/health
export MUGAMBO_M2_NEXT_REPO=https://github.com/your-user/publish-next-example
export MUGAMBO_M2_NEXT_HEALTH=/api/health
pnpm test:deploy
MUGAMBO_BROWSER_M2=1 pnpm test:browser deploy-vm.spec.ts
```

Use the matching `_BRANCH` and `_DIR` variables if needed. `MUGAMBO_M2_APPLY_DOCKER=1` explicitly opts the API test into installing Docker on a fresh test VM. To validate a fresh setup, set that only for a disposable VM you control. The normal test suite does not install Docker or contact a VPS.
