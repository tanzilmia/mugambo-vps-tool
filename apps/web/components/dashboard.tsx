"use client";

import { Activity, Rocket, ArrowRight, Boxes, Cable, Circle, FolderClosed, KeyRound, LayoutDashboard, LogOut, Server, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Overview, SessionView } from "@mugambo/shared";
import { api, asRequestError, RequestError } from "./client";
import { ConnectPanel } from "./connect";
import { DeployPanel } from "./deploy";
import { en } from "./copy";
import { FileManager } from "./files";
import { ServerOverview } from "./overview";
import { Failure, Heading, Progress } from "./ui";

type View = { screen: "overview" | "files" | "deploy"; path: string };
const firstView: View = { screen: "overview", path: "" };
function currentView(): View {
  const query = new URLSearchParams(window.location.search);
  const screen = query.get("view");
  return { screen: screen === "files" || screen === "deploy" ? screen : "overview", path: query.get(screen === "deploy" ? "project" : "path") ?? "" };
}

export function Dashboard() {
  const [session, setSession] = useState<SessionView | null>(null);
  const [initial, setInitial] = useState(true);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const [working, setWorking] = useState(false);
  const [view, setView] = useState(firstView);
  const bootstrap = useRef(false);

  useEffect(() => {
    function onPop() { setView(currentView()); }
    window.addEventListener("popstate", onPop);
    if (!bootstrap.current) {
      bootstrap.current = true;
      onPop();
      const hash = new URLSearchParams(window.location.hash.slice(1));
      const key = hash.get("owner");
      if (key) window.history.replaceState(null, "", window.location.pathname + window.location.search);
      void api<SessionView>("/session").catch((cause) => {
        if (key && asRequestError(cause).code === "OWNER_REQUIRED") return api<SessionView>("/session", { method: "POST", body: { key } });
        throw cause;
      }).then(setSession).catch((cause) => {
        const issue = asRequestError(cause);
        if (issue.code !== "OWNER_REQUIRED") setError(issue);
      }).finally(() => setInitial(false));
    }
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const onGone = useCallback((issue: RequestError) => {
    setError(issue);
    setOverview(null);
    setSession((old) => issue.code === "OWNER_REQUIRED" || !old ? null : { ...old, connected: null });
  }, []);

  const refresh = useCallback(async () => {
    setWorking(true);
    setError(null);
    try {
      setOverview(await api<Overview>("/overview"));
    } catch (cause) {
      const issue = asRequestError(cause);
      if (issue.code === "OWNER_REQUIRED" || issue.code === "DISCONNECTED") onGone(issue);
      else setError(issue);
    } finally { setWorking(false); }
  }, [onGone]);

  const connected = !!session?.connected;
  useEffect(() => {
    if (connected && view.screen === "overview") void refresh();
  }, [connected, view.screen, refresh]);

  function navigate(screen: View["screen"], path = "") {
    const query = new URLSearchParams();
    if (screen !== "overview") query.set("view", screen);
    if (path) query.set(screen === "deploy" ? "project" : "path", path);
    window.history.pushState(null, "", `/${query.size ? "?" + query.toString() : ""}`);
    setView({ screen, path });
  }

  async function bootstrapManually(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = new FormData(form).get("ownerKey");
    form.reset();
    setError(null);
    setWorking(true);
    try {
      setSession(await api<SessionView>("/session", { method: "POST", body: { key } }));
    } catch (cause) {
      setError(asRequestError(cause));
    } finally { setWorking(false); }
  }

  async function disconnect() {
    if (!session) return;
    setWorking(true);
    setError(null);
    try {
      setSession(await api<SessionView>("/connection", { method: "DELETE", csrf: session.csrf }));
      setOverview(null);
      navigate("overview");
    } catch (cause) {
      const issue = asRequestError(cause);
      if (issue.code === "OWNER_REQUIRED") onGone(issue);
      else setError(issue);
    } finally { setWorking(false); }
  }

  async function initialize() {
    if (!session) return;
    setWorking(true);
    setError(null);
    try {
      await api("/workspace", { method: "POST", csrf: session.csrf });
      await refresh();
    } catch (cause) {
      const issue = asRequestError(cause);
      if (issue.code === "OWNER_REQUIRED" || issue.code === "DISCONNECTED") onGone(issue);
      else setError(issue);
    } finally { setWorking(false); }
  }

  const activeView = !connected ? "connect" : view.screen;
  return <div className="shell">
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className="sidebar">
      <div className="brand"><span className="brand-logo"><Boxes size={26} strokeWidth={1.8} aria-hidden /></span><div><strong>{en.brand}</strong><small>{en.product}</small></div></div>
      <div className="sidebar-rule" />
      <nav aria-label="Main menu">
        <div className="nav-label">Workspace</div>
        {connected ? <>
          <button type="button" className="nav-item" aria-current={activeView === "overview" ? "page" : undefined} disabled={working} onClick={() => navigate("overview")}><LayoutDashboard size={18} aria-hidden />{en.overview}<span className="nav-index">01</span></button>
          <button type="button" className="nav-item" aria-current={activeView === "files" ? "page" : undefined} disabled={working} onClick={() => navigate("files")}><FolderClosed size={18} aria-hidden />{en.files}<span className="nav-index">02</span></button>
          <button type="button" className="nav-item" aria-current={activeView === "deploy" ? "page" : undefined} disabled={working} onClick={() => navigate("deploy")}><Rocket size={18} aria-hidden />Deploy<span className="nav-index">03</span></button>
        </> : <span className="nav-item" aria-current="page"><Cable size={18} aria-hidden />{en.connect}<span className="nav-index">01</span></span>}
      </nav>
      <div className="later"><Activity size={16} aria-hidden /><div><strong>{en.coming}</strong><span>Domains and HTTPS</span></div></div>
      <div className="sidebar-meta"><Circle size={10} aria-hidden /> <span>{en.local}</span><strong>M0–M2</strong></div>
    </aside>
    <div className="body-shell">
      <header className="topbar">
        <div className="top-label"><Server size={17} aria-hidden /> {connected ? session?.connected?.host : "Server workspace"}</div>
        <div className="top-actions">
          <span className={`connection-pill ${connected ? "online" : ""}`}><span aria-hidden />{connected ? en.connected : en.offline}</span>
          {connected && <button type="button" className="button quiet disconnect" disabled={working} onClick={() => void disconnect()}><LogOut size={16} aria-hidden /> Disconnect</button>}
        </div>
      </header>
      <main className="main" id="main">
        {initial ? <Progress>{en.load}</Progress> : !session ? <>
          <Heading step="00 / Local owner" title="Open Mugambo" intro="Only the owner of this workstation can open the dashboard. Use the private local link printed when Mugambo starts." />
          <section className="panel owner-panel">
            <div className="panel-head"><span className="panel-icon"><KeyRound size={20} /></span><div><h2>Owner access</h2><p>Local dashboard sign-in</p></div></div>
            <form className="panel-body" onSubmit={bootstrapManually}>
              <Failure error={error} />
              <label htmlFor="owner-key">Owner access key</label>
              <input id="owner-key" name="ownerKey" type="password" autoComplete="off" required />
              <button className="button primary" type="submit" disabled={working}>{working ? "Opening…" : "Open dashboard"}<ArrowRight size={17} aria-hidden /></button>
            </form>
          </section>
        </> : !session.connected ? <>
          <Failure error={error} />
          <ConnectPanel csrf={session.csrf} saved={session.lastTarget} onConnected={(value) => { setError(null); setSession(value); navigate("overview"); }} />
        </> : activeView === "files" ? <>
          <Failure error={error} />
          <FileManager csrf={session.csrf} target={session.connected} path={view.path} maxBytes={session.maxFileBytes}
            navigate={(path) => navigate("files", path)} onGone={onGone} />
        </> : activeView === "deploy" ? <DeployPanel csrf={session.csrf} selected={view.path} pick={(id) => navigate("deploy", id)} onGone={onGone} />
          : <ServerOverview data={overview} error={error} working={working} refresh={() => void refresh()} openFiles={() => navigate("files")} initialize={() => void initialize()} />}
        <footer><ShieldCheck size={15} aria-hidden /> Local dashboard · Passwords are not stored</footer>
      </main>
    </div>
  </div>;
}
