# Mugambo Server Toolkit

**Product requirements and Codex implementation brief**

## 1. What to build

Mugambo is an **open-source, self-hosted visual control panel for Linux VPSs**. It is for people who have a VPS and an app to run but do not know how to work with SSH, Docker, Linux files, DNS, or deployment logs.

**Product promise:** Open Mugambo, connect to your VPS with its IP address, username, and password, then deploy and manage an app visually. The user does not need to log in to the VPS manually or install a Mugambo agent before connecting. An existing VPS and credentials with sufficient permissions for the selected task are still required.

Mugambo must let users start with a task ("Deploy a project"), not with infrastructure concepts ("Create a container"). After a failure it must show what failed, what it knows about why, and the safest useful next action. This is a visual server-management product, not just a GitHub deploy button or a browser terminal.

## 2. Delivery scope

| Stage | What must work | Verification environment |
| --- | --- | --- |
| **M0 — Local test target** | Reproducible Ubuntu SSH fixture, local Mugambo app, fixture start/reset instructions | Docker Desktop on an Apple Silicon Mac mini |
| **M1 — First working slice** | Connect, verify the SSH host, authenticate, see server information, browse and manage files in a managed workspace | The local SSH fixture |
| **M2 — Deploy an app** | Preflight, guided Docker setup on a supported fresh host, public GitHub deploy, managed Next.js and Node.js presets, health checks, logs, authenticated launch of a local preview, redeploy | Ubuntu VM or disposable VPS with a real Docker Engine |
| **M3 — Release the MVP** | Domain and HTTPS, app release rollback, activity history, simple Server Map, Mugambo Doctor and onboarding docs | Disposable Ubuntu VPS for public DNS and HTTPS tests |
| **Later** | Private repositories, branch webhooks, advanced Dockerfile/Compose support, database templates, backups and restores, multi-server UI, team access | Scope separately after MVP |

**MVP boundaries:** One owner and one connected target at a time. Start with Ubuntu Server 24.04 LTS as the supported target. Test amd64 and arm64 before advertising either untested combination. No hosted multi-tenant service, unrestricted filesystem access, arbitrary remote command input, browser terminal, firewall editor, DNS-provider integration, or database rollback in the MVP. Do not scan for hosts or try credentials automatically. Connect only to the server the owner enters and is authorized to manage.

## 3. End-to-end user journey

1. **Connect your server.** Enter VPS IP or hostname, SSH username, and password. Put the SSH port (default 22) and SSH key option under advanced settings. Show the host fingerprint on first connection and ask the owner to verify it before sending credentials. If the host key changes, stop and explain how to verify the change. Never silently trust a changed key.
2. **Check your server.** After login, show OS, CPU architecture, RAM, disk and available deploy capabilities. Describe what exists, what is missing, and what Mugambo can do with the current user. A user without install privileges can still use permitted read and file operations.
3. **Choose a task.** Show **Deploy a project**, **Manage files**, **Install an app**, and **Check server health**. A working sample app is the first install template. Never show inactive or mock actions as ready.
4. **Configure the project.** Paste a supported public GitHub URL, choose a branch, and optionally choose a repo subdirectory. Detect the framework and package manager where possible. Show the proposed port and settings. Ask for only required or explicitly declared environment variables, and allow user-defined ones.
5. **Review and deploy.** Preview the server, repository, branch, proposed runtime, data directory, and changes to be applied. Show progress as completed/current/pending steps. Explain failures with next actions and keep technical logs expandable. Closing or refreshing the tab must not stop a running job.
6. **Open the app.** A healthy app can be opened in a local preview without public DNS. The owner can then choose **Connect a domain** and follow the DNS and HTTPS checklist.
7. **Operate it.** From one project screen, see the live commit and health, view logs, redeploy new code, restart, manage files, or restore a known-good app release.

## 4. Functional requirements

### FR-01 — Connections and server readiness

- Use a server-side SSH client. The browser never connects to the VPS directly. Distinguish connection timeout, wrong credentials, unsupported authentication, changed host key, and missing permissions.
- Authenticate using password or SSH key by MVP. Implement password first. Never persist a VPS password. Keep temporary credentials server-side only until expiry or disconnect. The server record may retain label, address, port, username and the verified fingerprint.
- An optional **Remember this server** flow may generate one dedicated SSH key per target, with explicit consent to add its public key. Keep the private key in an OS key store or encrypted local storage with the master key outside the database. Allow forgetting the connection and clearly distinguish removing the local credential from removing its remote authorization. If secure persistence is not available, require reauthentication.
- Show a read-only preflight for Ubuntu version, architecture, managed workspace access, disk space, Git, Docker Engine, Docker access, and required port conflicts. Mark checks as passed, needs action, or not checked. Never show permission or resource guesses as facts.
- Guided Docker setup is allowed only on a supported target, with a preview and explicit owner action. Reuse a working compatible installation. Do not remove existing packages, replace unrelated services, overwrite global configs, or modify SSH/firewall policy as a side effect. Stop with an actionable error when requirements are not met.

### FR-02 — Project and deployment

- MVP inputs are a public GitHub HTTPS repository URL, branch, optional relative app directory, detected or manually selected preset, app port, optional HTTP health path, and environment variables with a secret flag. Reject unsupported source URLs or invalid relative paths before deployment.
- Support **Next.js** and **Node.js/Express**. Ship tested sample repos or fixture sources. Detect from package metadata and lockfiles, visibly mark suggestions, and let users correct them using supported presets and settings. Implement one tested package manager path first (npm with a lockfile). Unsupported or ambiguous layouts must explain what is expected. Do not silently switch runtime versions or package managers.
- Resolve and record the exact Git commit for each attempt. Check it out into a new managed release workspace. Do not run a blind pull into the live app folder or overwrite persistent files. A new build uses the selected commit and supported build recipe. Use managed Docker images and standard runtime configuration. Do not allow custom Dockerfile/Compose input or arbitrary build-command fields in the MVP.
- Accept and build repositories the owner trusts. Build application code in the managed container build environment, not by executing repository scripts on the VPS host. Do not pass runtime secrets to the build by default. Document that values deliberately exposed in client-side builds cannot be kept secret.
- Keep application build, runtime and published-route status separate. Pipeline steps are **Preflight → Fetch source → Build → Start candidate → Health check → Activate**. A new candidate receives app traffic only after passing health checks. A failed build or candidate must leave the previous healthy release available where one exists. Cap job duration and concurrent mutations. Serialize deploy, restart and rollback for the same app.
- Record each release's commit, image identifier, timestamp, status and required runtime settings. Rollback reactivates a retained successful release using its retained configuration (including secure references to required secret versions) and verifies health. If the image or required configuration is missing, explain that rollback is unavailable. Keep persistent data separate from release folders. **App rollback does not undo file edits, database migrations, or database changes.**

### FR-03 — File Manager

- Show the owner's **Server workspace** before projects are created. Afterward, show **App Data / Uploads** and **Source Code** as distinct locations. Scope operations to a dedicated Mugambo workspace on that server and, where applicable, the selected project.
- Use SFTP for listing, upload, download, creating folders and renaming. Add delete with exact selection and a confirmation after basic operations are verified. Add supported text-file editing with unsaved-change detection later. Keep checked-out Git source read-only in the UI.
- Validate path boundaries on the backend for every operation, including both ends of a rename. Prevent traversal and symlink escapes. If a write path cannot be constrained reliably, reject it. Use size limits, stream uploads/downloads, and do not leave partial files on interruption. Do not serve active uploaded content from the dashboard origin.
- Make persistence visible. Files in app data must survive deploy and rollback. Warn before any action that permanently deletes stored data. Do not remove data when disconnecting a server or ordinarily stopping/redeploying an app.

### FR-04 — Logs, preview, domains and HTTPS

- Stream structured deploy events and bounded log output. On page reload, restore job state and replay missed events from a cursor. Separate build and runtime logs. Redact known secrets in output and never show raw credentials in UI errors.
- Offer local preview through a scoped SSH tunnel to the managed app. Bind the preview listener to loopback by default and launch it from the authenticated dashboard. Serve app content on a separate origin from Mugambo, without dashboard cookies or credentials. Preview is for this machine, not a public URL or a general-purpose forwarding tool.
- Use a Mugambo-managed Caddy route on supported hosts. Show expected DNS records, DNS check, route status and certificate status separately. Let the user copy the expected record and recheck. On existing reverse-proxy or listener conflicts, explain the conflict without replacing unrelated configuration. Do not claim a real certificate is valid without checking it.

### FR-05 — Server Map, Mugambo Doctor and activity

- **Server Map** shows the server, apps, active releases, domains, and managed data locations. Each item links to its detail page. Only show what was discovered or configured.
- **Mugambo Doctor** begins with three cases: required environment variable missing, app port or health check mismatch, and DNS resolving incorrectly. Show **What failed**, **What we checked**, and **What to do next**. Link to the right settings. If the cause is uncertain, say so and expose relevant evidence. Never fabricate a diagnosis.
- **Preview Changes** before install, route changes, rollback or deletion. Show the affected server, app and data, and the outcome to expect. Use clear confirmation for destructive actions. Do not make harmless reads require confirmation.
- **Activity** records time, action, target, result and related deploy/job ID. After a backend restart, reconcile running jobs with actual target state or mark them interrupted. Never silently rerun an uncertain mutation.

## 5. UI and copy

- Main screens: **Connect**, **Server Overview**, **Deploy Wizard**, **Project**, **Files**, **Doctor**, **Activity**, and **Settings**. The project page has overview, deploys, logs, environment, domains and data views.
- Plain language by default, with technical details expandable. Pair status colors with labels and icons. Handle loading, empty, denied, failed, disconnected and retry states. Make forms and live statuses keyboard-accessible. Provide a responsive layout, desktop-first for large log and file views.
- Keep UI strings outside business logic. Ship English first and prepare for Bangla. Avoid putting terminal commands in the happy path. Optional technical explanations or DNS-provider instructions belong behind a clearly labeled link.
- Sample failure copy: “Build passed, but your app did not answer on port 3000. Check the port in **App settings**, then run the health check again.” Only show this when there is evidence for that condition.

## 6. Architecture and operating constraints

- **Suggested baseline:** pnpm TypeScript monorepo, Next.js and Tailwind for the web UI, a Node.js/Fastify API, SQLite with migrations, and a local background worker. Use SSE for deploy events. Choose one supported Node version and pin it in local setup and CI. Keep the browser, API, job execution and target-server operations separate. Do not run SSH or long-running work in client components or Edge routes.
- **Suggested layout:** `apps/web`, `apps/api`, `packages/server-ops`, `packages/shared`, `infra/test-vps`, and `docs`. Initially the worker can run alongside the API as long as jobs, leases and events are persisted and do not rely on the browser connection. Prefer a same-origin API from the dashboard.
- **Core records:** Server, Project, Deployment, Release, Domain, Job, JobEvent and CredentialRef. Store secret values separately from general project metadata and log/event rows. Track state transitions, timestamps and stable error codes.
- **Network boundary:** Run the MVP control plane locally, with loopback-only listeners by default, an owner session, same-origin controls and CSRF protection for mutations. Do not enable public or shared hosting by default. Validate requested SSH destinations, and deny special-use and sensitive service addresses other than explicitly opted-in local/LAN test targets. Recheck resolved addresses before connecting. Do not expose generic SSH, HTTP proxy or webhook command endpoints.
- **Privilege boundary:** Use typed, allowlisted operations through the worker. Never interpolate user input into arbitrary shell commands. Do not mount the host Docker socket into the dashboard or SSH test fixture. Use the minimum remote account permissions needed for each operation. Admin actions belong behind narrowly scoped tasks and visible owner consent. Git/build containers must not get privileged mode or broad host mounts through project inputs.
- **Reliability:** Pin and verify host keys, use timeouts, DB migrations, mutually exclusive app mutations, actionable typed errors and bounded logs. Keep limits configurable and test interrupted jobs. Surface environment limitations honestly. Never mark a feature verified from mocks alone.

## 7. Local Ubuntu test fixture

- Build a **separate** Ubuntu container named `mugambo-test-vps` with OpenSSH, SFTP, Git, a non-root test user, and a writable seeded workspace. Publish container port `22` only on `127.0.0.1:2222` for a backend running directly on the Mac. If both run in Compose, use the fixture service name and port `22` on a dedicated network instead.
- Generate or configure a fixture-only password outside version control. Document how to obtain its host fingerprint locally and how to reset the fixture intentionally. Keep the fingerprint stable across routine restarts and test the changed-fingerprint flow separately. Do not require a public VPS for M0 or M1.
- Use the fixture to verify SSH auth, server info, SFTP, Git access and UI states. A simulated pipeline can be used in tests if clearly labeled. **Do not count the SSH fixture as validation of real Docker provisioning, system services, public DNS or TLS.** Do not use privileged Docker-in-Docker to bypass this distinction. Test M2 on an Ubuntu VM or disposable VPS and M3 public DNS/HTTPS on a suitable VPS.

## 8. Acceptance checks

| Stage | Check | Pass condition |
| --- | --- | --- |
| M0 | Fresh local setup | Following the README starts the fixture and app. Mac-native backend reaches fixture SSH at `127.0.0.1:2222`. |
| M1 | First connect and reconnect | The verified server opens. Wrong password, unreachable host and changed host key are distinct. Unverified/changed host keys never receive credentials. |
| M1 | Core File Manager path | Upload, refresh, download and rename a folder or file as supported. Downloaded bytes match. Outside-workspace paths and symlink escapes fail without mutation. |
| M1 | Private connection data | Password never appears in persisted records, test snapshots or logs. Disconnect clears temporary credential access. |
| M2 | Real setup and deploy | On a supported Ubuntu host, review and apply Docker setup if missing, deploy each sample preset from GitHub, see the exact commit, and open a healthy local preview. |
| M2 | Build failure and tab reload | Close/reopen or reload mid-job. Progress and logs resume. A failing new build does not replace the running version. |
| M3 | Domain, rollback and recovery | Wrong DNS gives a useful correction. Correct public DNS yields a verified HTTPS route. Rollback restores a known-good release and persistent data remains unchanged. |
| M3 | Beginner usability | Someone unfamiliar with VPS deployment can use supplied credentials to connect, deploy the sample app, and recover from one deliberate config error using only the UI. Record friction points. |

Add unit tests for parsing, validation, path boundaries, secret redaction and state transitions. Add integration tests with the SSH fixture and a browser smoke test for connect → overview → file upload. Keep Docker Engine and public TLS tests separate from the local default suite.

## 9. Open-source release and future scope

- Provide README quick start, screenshots or a short walkthrough, supported target matrix, fixture instructions, security model, troubleshooting, update/uninstall behavior, and contribution guidance. Confirm an open-source license before public release. A permissive license such as MIT is a reasonable proposal.
- Make deployment portable. Keep runtimes standard and plan an export of managed config with secrets omitted. Uninstalling Mugambo should not implicitly remove user apps or data. Document how to recover access to managed apps.
- Next after MVP: private GitHub access with repository-scoped auth, verified push webhooks for auto-deploy, custom Dockerfile/Compose, richer Docker and app templates, and database provisioning with tested backup and restore. Later: resource alerts, staging, multiple managed servers, and explicit team roles.

## 10. Instructions for Codex

Treat this document as the product specification. **Implement M0 and M1 first. Do not implement M2 or M3 in the first pass.** No VPS is available right now. The immediate goal is to prove the real local flow **Connect → Server Overview → Upload a file → Refresh → See and download the saved file**.

1. Inspect the repository and its instructions. If the repo is empty, scaffold the suggested stack. If it already has a compatible structure, reuse it and avoid unrelated changes.
2. Implement the local Ubuntu SSH fixture, then a real backend SSH/SFTP adapter and the minimal UI for the first flow. A fixture or mock cannot stand in for the actual SSH/SFTP integration. Do not embed credentials in code, examples with real values, or committed config.
3. Add unit and fixture-backed tests, a browser smoke test, README setup instructions, and `.env.example` with placeholders. Keep the local run path simple. If a test requires a capability missing in the execution environment, report it as unverified and provide the exact command to run on the Mac.
4. Run the checks you can actually execute. Report what runs, the local commands to reproduce it, checks passed and not run, and remaining work for M2. Do not claim managed Docker deploy, rollback or public HTTPS until tested in their intended environment.
