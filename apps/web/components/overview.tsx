import { ArrowRight, CircuitBoard, Cpu, FolderOpen, HardDrive, MemoryStick, RefreshCw, ShieldCheck } from "lucide-react";
import type { Check, Overview } from "@mugambo/shared";
import { type RequestError } from "./client";
import { checkLabels, en, formatBytes, messages } from "./copy";
import { Failure, Heading, Progress, Status } from "./ui";

function evidence(check: Check, data: Overview) {
  if (check.reason) return messages[check.reason];
  if (check.id === "workspace") return "The workspace directory can be opened over SFTP.";
  if (check.id === "ports") return "No application port has been selected.";
  if (check.id === "disk") return data.diskAvailableBytes === null ? "Disk capacity could not be read." : `${formatBytes(data.diskAvailableBytes)} available · 1 GiB readiness threshold`;
  if (check.id === "dockerAccess") {
    if (check.status === "passed") return "The SSH user can reach the Docker Engine.";
    if (check.value === "denied") return "The SSH user can’t write to the Docker socket.";
    if (check.value === "no-socket") return "The default Docker Engine socket is missing.";
    if (check.value === "unreachable") return "The Docker CLI could not confirm a running engine.";
    return "Docker Engine access was not verified.";
  }
  if (check.id === "docker" && check.status === "needs_action") return "Docker was not found in the SSH user’s PATH.";
  if (check.id === "git" && check.status === "needs_action") return "Git was not found in the SSH user’s PATH.";
  return check.value ?? "No result was reported.";
}

export function ServerOverview({ data, error, working, refresh, openFiles, initialize }: {
  data: Overview | null; error: RequestError | null; working: boolean;
  refresh: () => void; openFiles: () => void; initialize: () => void;
}) {
  return <>
    <Heading step="02 / Server check" title={en.titleOverview} intro={en.introOverview}>
      <button className="button secondary" type="button" disabled={working} onClick={refresh}><RefreshCw size={16} aria-hidden /> Refresh checks</button>
    </Heading>
    <Failure error={error} />
    {!data ? working && <Progress>Reading server information…</Progress> : <>
      <div className="metric-grid">
        {[
          { label: "Operating system", value: data.os ?? "Not checked", icon: CircuitBoard },
          { label: "Architecture", value: data.architecture ?? "Not checked", icon: Cpu },
          { label: "Total memory", value: formatBytes(data.ramBytes), icon: MemoryStick },
          { label: "Disk available", value: formatBytes(data.diskAvailableBytes), icon: HardDrive },
        ].map(({ label, value, icon: Icon }) => <article className="metric" key={label}><Icon size={21} aria-hidden /><p>{label}</p><strong>{value}</strong></article>)}
      </div>
      <div className="overview-grid">
        <section className="panel" aria-labelledby="readiness">
          <div className="panel-head"><span className="panel-icon"><ShieldCheck size={20} /></span><div><h2 id="readiness">Readiness checks</h2><p>Read-only results from your server</p></div></div>
          <ul className="checks">{data.checks.map((check) => <li key={check.id}><div><strong>{checkLabels[check.id]}</strong><p>{evidence(check, data)}</p></div><Status status={check.status} /></li>)}</ul>
        </section>
        <aside className="panel workspace-card">
          <div className="panel-head"><span className="panel-icon"><FolderOpen size={20} /></span><div><h2>{en.workspace}</h2><p>A dedicated area on this server</p></div></div>
          <div className="panel-body">
            <p>{data.workspace === "ready" ? "Upload files, create folders or download an existing file. Mugambo won’t browse outside this workspace." : data.workspace === "missing" ? messages.WORKSPACE_MISSING : messages.WORKSPACE_DENIED}</p>
            <code>~/.mugambo/workspace</code>
            {data.workspace !== "denied" && <button className="button primary" type="button" disabled={working} onClick={data.workspace === "ready" ? openFiles : initialize}>
              {data.workspace === "ready" ? en.titleFiles : "Create workspace"}<ArrowRight size={16} aria-hidden />
            </button>}
            <details className="technical"><summary>Server identity</summary><span className="identity">{data.target.username}@{data.target.host}:{data.target.port}</span><code className="fingerprint">{data.target.fingerprint}</code></details>
          </div>
        </aside>
      </div>
    </>}
  </>;
}
