import { ArrowRight, Box, CircleAlert, ExternalLink, GitBranch, Plus, RefreshCw, Server, Terminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { deploySteps, type DeploymentReadiness, type DeploySettings, type EnvInput, type Job, type JobEvent, type Project, type SourceInspection } from "@mugambo/shared";
import { api, asRequestError, RequestError } from "./client";
import { formatBytes, messages } from "./copy";
import { Failure, Heading, Progress } from "./ui";

type Review = { key: string; target: string; settings: DeploySettings; commit: string; runtime: string; environment: { name: string; secret: boolean }[]; data: string };
const emptySettings: DeploySettings = { repository: "", branch: "main", directory: "", preset: "node", port: 3000, healthPath: "/" };
const stepLabels = { preflight: "Preflight", fetch: "Fetch source", build: "Build", candidate: "Start candidate", health: "Health check", activate: "Activate" };
const terminal = (job: Job) => job.state !== "queued" && job.state !== "running";
const presets = { next: "Next.js", node: "Node.js" };
const readinessCopy = {
  "unsupported-target": "Deployment requires an Ubuntu 24.04 VM or VPS. The local SSH fixture is for file management only.",
  "git-missing": "Git did not report a version. Install Git on the target before deploying.",
  "disk-insufficient": "Free up at least 3 GiB for images and builds.",
  "disk-unknown": "Available disk space could not be verified.",
  "docker-missing": "No supported Docker Engine installation was found.",
  "docker-blocked": "A Docker installation or socket was found but Mugambo could not verify access. Mugambo won't replace it.",
  "docker-unknown": "Mugambo could not confirm whether Docker is available.",
};

function JobPanel({ id, finished }: { id: string; finished: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [error, setError] = useState<RequestError | null>(null);
  const callback = useRef(finished);
  useEffect(() => { callback.current = finished; }, [finished]);

  useEffect(() => {
    let cancelled = false;
    let stream: EventSource | undefined;
    function add(event: JobEvent) {
      setEvents((old) => old.some((item) => item.id === event.id) ? old : [...old, event].slice(-390));
    }
    function status(next: Job) {
      if (cancelled) return;
      setJob(next);
      if (terminal(next)) {
        stream?.close();
        callback.current();
      }
    }
    void api<{ job: Job; events: JobEvent[] }>(`/deploy/jobs/${id}`).then((data) => {
      if (cancelled) return;
      setEvents(data.events);
      setJob(data.job);
      if (terminal(data.job)) { callback.current(); return; }
      stream = new EventSource(`/api/deploy/jobs/${id}/events?after=${data.events.at(-1)?.id ?? 0}`);
      stream.addEventListener("job-event", (event) => add(JSON.parse((event as MessageEvent).data)));
      stream.addEventListener("status", (event) => status(JSON.parse((event as MessageEvent).data)));
      stream.onerror = () => { if (stream?.readyState === EventSource.CLOSED) setError(new RequestError("DISCONNECTED")); };
    }).catch((cause) => { if (!cancelled) setError(asRequestError(cause)); });
    return () => { cancelled = true; stream?.close(); };
  }, [id]);

  if (!job) return error ? <Failure error={error} /> : <Progress>Loading deployment progress…</Progress>;
  const index = job.step ? deploySteps.indexOf(job.step) : -1;
  const recent = events.filter((event) => event.kind !== "log").at(-1);
  const logs = events.filter((event) => event.kind === "log");
  return <section className="panel" aria-label="Job progress">
    <div className="panel-head"><span className="panel-icon"><Terminal size={20} /></span><div><h2>{job.type === "docker" ? "Docker setup" : "Deployment progress"}</h2><p role="status">{job.state[0].toUpperCase() + job.state.slice(1)}{recent ? ` · ${recent.text}` : ""}</p></div></div>
    <div className="panel-body">
      <Failure error={error ?? (job.error && Object.hasOwn(messages, job.error) ? new RequestError(job.error as keyof typeof messages) : null)} />
      {job.type === "deploy" && <ol className="deploy-steps" aria-label="Deployment stages">{deploySteps.map((step, i) => {
        const state = job.state === "succeeded" || index > i ? "Done" : index === i ? terminal(job) ? "Stopped" : "Current" : "Pending";
        return <li className={state.toLowerCase()} key={step}><strong>{stepLabels[step]}</strong><span>{state}</span></li>;
      })}</ol>}
      <details className="technical output-logs"><summary>{job.type === "docker" ? "Setup output" : "Technical deploy output"} ({logs.length})</summary>
        <pre tabIndex={0}>{logs.map((event) => event.text).join("\n") || "No output yet."}</pre>
      </details>
    </div>
  </section>;
}

export function DeployPanel({ csrf, selected, pick, onGone }: {
  csrf: string; selected: string; pick: (id?: string) => void; onGone: (error: RequestError) => void;
}) {
  const [readiness, setReadiness] = useState<DeploymentReadiness | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [setup, setSetup] = useState<Job | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const [working, setWorking] = useState(false);
  const [settings, setSettings] = useState<DeploySettings>(emptySettings);
  const [inspection, setInspection] = useState<SourceInspection | null>(null);
  const [env, setEnv] = useState<EnvInput[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewDocker, setReviewDocker] = useState(false);
  const [draft, setDraft] = useState(false);
  const [focusJob, setFocusJob] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [replaceEnv, setReplaceEnv] = useState(false);
  const [health, setHealth] = useState<{ status: number | null; healthy: boolean } | null>(null);

  const issue = useCallback((cause: unknown) => {
    const current = asRequestError(cause);
    if (current.code === "DISCONNECTED" || current.code === "OWNER_REQUIRED") onGone(current);
    else setError(current);
  }, [onGone]);

  const reload = useCallback(async () => {
    try {
      const [status, list] = await Promise.all([
        api<{ readiness: DeploymentReadiness; setup: Job | null }>("/deploy/readiness"),
        api<Project[]>("/projects"),
      ]);
      setReadiness(status.readiness);
      setSetup(status.setup);
      setProjects(list);
    } catch (cause) { issue(cause); }
  }, [issue]);

  useEffect(() => { void reload(); }, [reload]);

  async function action(work: () => Promise<void>) {
    setError(null);
    setWorking(true);
    try { await work(); } catch (cause) { issue(cause); }
    finally { setWorking(false); }
  }

  const project = projects.find((item) => item.id === selected);
  const viewProject = (id?: string) => {
    setDraft(false); setFocusJob(null); setRuntime(null); setPreview(null); setReview(null); setError(null); setEditing(false); setReplaceEnv(false); setHealth(null); pick(id);
  };
  const ready = readiness?.issues.length === 0;
  const currentJob = focusJob ?? project?.deploys[0]?.id ?? (setup?.state === "running" || setup?.state === "queued" ? setup.id : null);
  const jobsWorking = projects.some((item) => item.deploys[0] && !terminal(item.deploys[0])) || !!(setup && !terminal(setup));

  function updateSource(field: "repository" | "branch" | "directory", value: string) {
    setInspection(null);
    setReview(null);
    setSettings((current) => ({ ...current, [field]: value }));
  }

  function checkSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action(async () => {
      setReview(null);
      const checked = await api<SourceInspection>("/deploy/source", { method: "POST", csrf, body: settings });
      setInspection(checked);
      setSettings((current) => ({ ...current, ...{ repository: checked.repository, branch: checked.branch, directory: checked.directory, preset: checked.preset } }));
    });
  }

  async function reviewDeploy() {
    setReview(null);
    setReviewDocker(false);
    await action(async () => {
      const body = project ? editing ? { projectId: project.id, branch: settings.branch, directory: settings.directory, preset: settings.preset,
        port: settings.port, healthPath: settings.healthPath, ...(replaceEnv && { environment: env }) } : { projectId: project.id }
        : { ...settings, environment: env };
      setReview(await api<Review>("/deploy/review", { method: "POST", csrf, body }));
    });
  }

  function acceptDeploy() {
    if (!review) return;
    void action(async () => {
      const job = await api<Job>("/deploy", { method: "POST", csrf, body: { key: review.key, confirmed: true } });
      setReview(null); setFocusJob(job.id); setDraft(false); setEnv([]); setInspection(null); setRuntime(null); setPreview(null); setEditing(false); setReplaceEnv(false); setHealth(null);
      if (job.projectId) pick(job.projectId);
      setProjects(await api<Project[]>("/projects"));
    });
  }

  function install() {
    void action(async () => {
      const job = await api<Job>("/deploy/docker", { method: "POST", csrf, body: { confirmed: true } });
      setReviewDocker(false); setSetup(job); setFocusJob(job.id);
    });
  }

  function openPreview() {
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    void action(async () => {
      try {
        const response = await api<{ url: string }>(`/projects/${project!.id}/preview`, { method: "POST", csrf, body: {} });
        if (tab) tab.location.href = response.url;
        else setPreview(response.url);
      } catch (cause) {
        tab?.close();
        throw cause;
      }
    });
  }

  return <>
    <Heading step="04 / Deploy" title={project ? "Project releases" : "Deploy a project"}
      intro={project ? "See the active release, troubleshoot a build, or deploy the latest commit on the same branch." : "Deploy a public GitHub repository to your connected Ubuntu server. Review what changes before you start."}>
      {project && <button type="button" className="button secondary" onClick={() => viewProject()}>All projects</button>}
    </Heading>
    <Failure error={error} />
    {!readiness && !error && <Progress>Checking deployment readiness…</Progress>}
    {readiness && <section className="panel deploy-card">
      <div className="panel-head"><span className="panel-icon"><Server size={20} /></span><div><h2>{ready ? "Ready to deploy" : "Server readiness"}</h2><p>{readiness.host} · {readiness.dockerVersion ? `Docker Engine ${readiness.dockerVersion}` : "Docker Engine not ready"} · {formatBytes(readiness.availableBytes)} free</p></div>
        <button type="button" className="icon-button close-dialog" aria-label="Refresh deployment readiness" onClick={() => void reload()}><RefreshCw size={17} /></button></div>
      {readiness.issues.length > 0 && <div className="panel-body">
        <ul className="deploy-issues">{readiness.issues.map((item) => <li key={item}><CircleAlert size={15} aria-hidden />{readinessCopy[item]}</li>)}</ul>
        {readiness.canInstall && !reviewDocker && <button className="button primary" type="button" disabled={working || jobsWorking} onClick={() => { setError(null); setReviewDocker(true); }}>Review Docker setup<ArrowRight size={17} /></button>}
        {setup && terminal(setup) && <button className="button secondary" type="button" onClick={() => setFocusJob(setup.id)}>View last Docker setup output</button>}
        {reviewDocker && <div className="change-review">
          <h3>Install Docker on {readiness.host}?</h3>
          <p>Mugambo will use the SSH account’s existing admin access to refresh Ubuntu’s package lists, install <code>docker.io</code> and <code>docker-buildx</code> without removing any packages, and start Docker. Mugambo won’t change your SSH policy or configure external app ports.</p>
          <div className="actions"><button type="button" className="button secondary" onClick={() => setReviewDocker(false)}>Cancel</button><button type="button" className="button primary" onClick={install} disabled={working || jobsWorking}>Install Docker</button></div>
        </div>}
      </div>}
    </section>}

    {!selected && projects.length > 0 && <section className="panel deploy-card">
      <div className="panel-head"><span className="panel-icon"><Box size={20} /></span><div><h2>Projects on this server</h2><p>{projects.length} tracked</p></div></div>
      <ul className="project-list">{projects.map((item) => <li key={item.id}>
        <div><strong>{item.settings.repository.split("/").at(-1)}</strong><p>{item.settings.branch} · {item.active ? `Live ${item.active.commit.slice(0, 12)}` : "No active release"}</p></div>
        <button type="button" className="button secondary" onClick={() => viewProject(item.id)}>Open project<ArrowRight size={15} /></button>
      </li>)}</ul>
    </section>}

    {!selected && ready && !draft && <button type="button" className="button primary deploy-card" disabled={jobsWorking || working}
      onClick={() => { setDraft(true); setSettings(emptySettings); setInspection(null); setEnv([]); setReview(null); }}>
      <Plus size={17} aria-hidden /> New deployment
    </button>}
    {draft && !selected && <section className="panel deploy-card">
      <div className="panel-head"><span className="panel-icon"><GitBranch size={20} /></span><div><h2>Public GitHub source</h2><p>npm with a lockfile · Next.js or Node.js</p></div></div>
      <div className="panel-body">
        <form onSubmit={checkSource}>
          <label htmlFor="deploy-repo">Repository URL</label>
          <input id="deploy-repo" type="url" placeholder="https://github.com/owner/repo" required value={settings.repository} onChange={(e) => updateSource("repository", e.target.value)} />
          <div className="field-grid">
            <div><label htmlFor="deploy-branch">Branch</label><input id="deploy-branch" value={settings.branch} required onChange={(e) => updateSource("branch", e.target.value)} /></div>
            <div><label htmlFor="deploy-directory">App directory (optional)</label><input id="deploy-directory" placeholder="Repository root" value={settings.directory} onChange={(e) => updateSource("directory", e.target.value)} /></div>
          </div>
          <button type="submit" className="button secondary" disabled={working}>Inspect repository</button>
          <button type="button" className="button quiet" disabled={working} onClick={() => {
            setInspection(null); setReview(null);
            setSettings({ ...emptySettings, repository: "https://github.com/cyclic-software/express-hello-world" });
          }}>Use Node.js sample</button>
        </form>
        {inspection && <form className="deploy-config" onSubmit={(event) => { event.preventDefault(); void reviewDeploy(); }}>
          <p><strong>{presets[inspection.preset]}</strong> suggested from <code>package.json</code>. npm lockfile found. Commit <code>{inspection.commit.slice(0, 12)}</code>.</p>
          <div className="field-grid three">
            <div><label htmlFor="deploy-preset">Preset</label><select id="deploy-preset" value={settings.preset} onChange={(e) => { setReview(null); setSettings({ ...settings, preset: e.target.value as DeploySettings["preset"] }); }}>{inspection.supported.map((item) => <option key={item} value={item}>{presets[item]}</option>)}</select></div>
            <div><label htmlFor="deploy-port">App port</label><input id="deploy-port" type="number" min={1024} max={65535} required value={settings.port || ""} onChange={(e) => { setReview(null); setSettings({ ...settings, port: e.target.valueAsNumber }); }} /></div>
            <div><label htmlFor="deploy-health">HTTP health path</label><input id="deploy-health" value={settings.healthPath} required onChange={(e) => { setReview(null); setSettings({ ...settings, healthPath: e.target.value }); }} /></div>
          </div>
          <details className="technical"><summary>Runtime environment variables</summary>
            <p>Add values your app requires. Runtime secrets are not available during builds. Do not treat values built into browser JavaScript as secret.</p>
            {env.map((line, index) => <div className="env-fields" key={index}>
              <input aria-label={`Variable name ${index + 1}`} placeholder="VARIABLE_NAME" value={line.name} pattern="[A-Z_][A-Z0-9_]*" required
                onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, name: e.target.value } : item)); }} />
              <input aria-label={`Variable value ${index + 1}`} placeholder="Value" type={line.secret ? "password" : "text"} value={line.value} autoComplete="off"
                onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, value: e.target.value } : item)); }} />
              <label className="checkbox"><input type="checkbox" checked={line.secret} onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, secret: e.target.checked } : item)); }} />Secret</label>
              <button type="button" className="icon-button" aria-label={`Remove variable ${index + 1}`} onClick={() => { setReview(null); setEnv(env.filter((_item, i) => i !== index)); }}><X size={16} /></button>
            </div>)}
            <button className="button secondary" type="button" disabled={env.length >= 24} onClick={() => setEnv([...env, { name: "", value: "", secret: true }])}>Add variable</button>
          </details>
          <button type="submit" className="button primary" disabled={working || jobsWorking}>Review deployment<ArrowRight size={17} /></button>
        </form>}
      </div>
    </section>}

    {project && <section className="panel deploy-card">
      <div className="panel-head"><span className="panel-icon"><Box size={20} /></span><div><h2>{project.settings.repository.split("/").at(-1)}</h2><p>{presets[project.settings.preset]} · {project.settings.branch}</p></div></div>
      <div className="panel-body">
        <dl className="review-spec">
          <div><dt>Active release</dt><dd>{project.active ? <code>{project.active.commit}</code> : "No active release yet"}</dd></div>
          <div><dt>App health</dt><dd>{health ? health.healthy ? `Healthy · HTTP ${health.status}` : health.status ? `Needs attention · HTTP ${health.status}` : "Needs attention · no HTTP response" : project.active ? "Passed when activated" : "Not checked"}</dd></div>
          <div><dt>Internal app port</dt><dd>{project.settings.port}</dd></div>
          <div><dt>Public route</dt><dd>Not published. Open a local preview to visit your app.</dd></div>
          <div><dt>Source code</dt><dd>{project.active ? <a href={`${project.settings.repository}/tree/${project.active.commit}`} target="_blank" rel="noreferrer">View this commit on GitHub</a> : project.settings.repository}. Deployed source is read-only from Mugambo.</dd></div>
          <div><dt>App data / uploads</dt><dd>Persistent volume mounted at <code>/data</code>. Separate from source code and server workspace files.</dd></div>
        </dl>
        <div className="actions deploy-config">
          <button className="button primary" type="button" disabled={!project.active || working} onClick={openPreview}>Open preview<ExternalLink size={16} aria-hidden /></button>
          {preview && <a className="button secondary" href={preview} target="_blank" rel="noreferrer">Continue to local preview</a>}
          <button className="button secondary" type="button" disabled={working || jobsWorking || !ready} onClick={() => void reviewDeploy()}>Review redeploy</button>
          <button className="button secondary" type="button" disabled={working || jobsWorking || !ready} onClick={() => {
            setReview(null); setEditing(!editing); setReplaceEnv(false); setEnv([]); setSettings(project.settings);
          }}>{editing ? "Close settings" : "Edit app settings"}</button>
          <button className="button secondary" type="button" disabled={!project.active || working} onClick={() => void action(async () => {
            const result = await api<{ lines: string[] }>(`/projects/${project.id}/logs`);
            setRuntime(result.lines);
          })}>Runtime logs</button>
          <button className="button secondary" type="button" disabled={!project.active || working} onClick={() => void action(async () => {
            setHealth(await api<{ status: number | null; healthy: boolean }>(`/projects/${project.id}/health`));
          })}>Check app health</button>
        </div>
        {editing && <form className="deploy-config" onSubmit={(event) => { event.preventDefault(); void reviewDeploy(); }}>
          <h3>Settings for the next release</h3>
          <div className="field-grid three">
            <div><label htmlFor="next-branch">Branch</label><input id="next-branch" value={settings.branch} required onChange={(e) => updateSource("branch", e.target.value)} /></div>
            <div><label htmlFor="next-port">App port</label><input id="next-port" type="number" min={1024} max={65535} required value={settings.port || ""} onChange={(e) => { setReview(null); setSettings({ ...settings, port: e.target.valueAsNumber }); }} /></div>
            <div><label htmlFor="next-health">HTTP health path</label><input id="next-health" value={settings.healthPath} required onChange={(e) => { setReview(null); setSettings({ ...settings, healthPath: e.target.value }); }} /></div>
          </div>
          <p>Current runtime variables {project.environment.length ? project.environment.map(({ name }) => name).join(", ") : "none"}.</p>
          <label className="checkbox"><input type="checkbox" checked={replaceEnv} onChange={(e) => { setReview(null); setReplaceEnv(e.target.checked); }} />Replace runtime variables for the next release</label>
          {replaceEnv && <>
            {env.map((line, index) => <div className="env-fields" key={index}>
              <input aria-label={`Replacement variable name ${index + 1}`} value={line.name} placeholder="VARIABLE_NAME" pattern="[A-Z_][A-Z0-9_]*" required onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, name: e.target.value } : item)); }} />
              <input aria-label={`Replacement variable value ${index + 1}`} value={line.value} placeholder="Value" type={line.secret ? "password" : "text"} autoComplete="off" onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, value: e.target.value } : item)); }} />
              <label className="checkbox"><input type="checkbox" checked={line.secret} onChange={(e) => { setReview(null); setEnv(env.map((item, i) => i === index ? { ...item, secret: e.target.checked } : item)); }} />Secret</label>
              <button type="button" className="icon-button" aria-label={`Remove replacement variable ${index + 1}`} onClick={() => { setReview(null); setEnv(env.filter((_item, i) => i !== index)); }}><X size={16} /></button>
            </div>)}
            <button className="button secondary" type="button" disabled={env.length >= 24} onClick={() => setEnv([...env, { name: "", value: "", secret: true }])}>Add replacement variable</button>
          </>}
          <button type="submit" className="button primary" disabled={working || jobsWorking}>Review changes<ArrowRight size={17} /></button>
        </form>}
        {runtime && <section className="output-logs deploy-config" aria-label="Runtime logs"><h3>Runtime logs</h3><pre tabIndex={0}>{runtime.join("\n") || "No runtime output."}</pre></section>}
        {project.deploys.length > 1 && <details className="technical deploy-config"><summary>Previous deploys</summary>
          <ul>{project.deploys.map((job) => <li key={job.id}><button className="button quiet" type="button" onClick={() => setFocusJob(job.id)}>{new Date(job.createdAt).toLocaleString()} · {job.state}</button></li>)}</ul>
        </details>}
      </div>
    </section>}

    {review && <section className="panel deploy-card" aria-label="Review deployment">
      <div className="panel-head"><span className="panel-icon"><CheckIcon /></span><div><h2>Review deployment</h2><p>Only a healthy candidate replaces the running release.</p></div></div>
      <div className="panel-body">
        <dl className="review-spec">
          <div><dt>Target</dt><dd>{review.target}</dd></div>
          <div><dt>Repository and branch</dt><dd>{review.settings.repository} · {review.settings.branch}</dd></div>
          <div><dt>App directory</dt><dd>{review.settings.directory || "Repository root"}</dd></div>
          <div><dt>Exact source commit</dt><dd><code>{review.commit}</code></dd></div>
          <div><dt>Build and runtime</dt><dd>{presets[review.settings.preset]} · npm · <code>{review.runtime}</code></dd></div>
          <div><dt>Network</dt><dd>Private app port {review.settings.port}. Health path <code>{review.settings.healthPath}</code>. No host port is published.</dd></div>
          <div><dt>Data and environment</dt><dd>{review.data}. {review.environment.length ? review.environment.map(({ name, secret }) => `${name}${secret ? " (secret)" : ""}`).join(", ") : "No runtime variables."}</dd></div>
        </dl>
        <p className="body-copy deploy-config">Only deploy repositories you trust. Mugambo runs their npm scripts inside the managed build container.</p>
        <div className="actions"><button className="button secondary" type="button" onClick={() => setReview(null)}>Cancel</button>
          <button className="button primary" type="button" disabled={working || jobsWorking} onClick={acceptDeploy}>Deploy this commit<ArrowRight size={17} /></button></div>
      </div>
    </section>}
    {currentJob && <JobPanel id={currentJob} key={currentJob} finished={() => { void reload(); }} />}
  </>;
}

function CheckIcon() { return <Box size={20} aria-hidden />; }
