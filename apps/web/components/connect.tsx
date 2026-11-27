import { ArrowLeft, ArrowRight, Fingerprint, KeyRound, LockKeyhole, Settings2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import type { HostVerification, SavedTarget, SessionView, Target } from "@mugambo/shared";
import { api, asRequestError, type RequestError } from "./client";
import { en } from "./copy";
import { Failure, Heading, RackGraphic } from "./ui";

export function ConnectPanel({ csrf, saved, onConnected }: { csrf: string; saved: SavedTarget | null; onConnected: (session: SessionView) => void }) {
  const [host, setHost] = useState(saved?.host ?? "");
  const [username, setUsername] = useState(saved?.username ?? "");
  const [port, setPort] = useState(saved?.port ?? 22);
  const [verification, setVerification] = useState<HostVerification | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const [working, setWorking] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const target: Target = { host, username, port };

  async function verify(event: FormEvent<HTMLFormElement>, replacement?: string) {
    event.preventDefault();
    setWorking(true);
    setError(null);
    try {
      const result = await api<HostVerification>(
        replacement === undefined ? "/connection/verify" : "/connection/trust-change",
        { method: "POST", csrf, body: replacement === undefined ? target : { ...target, fingerprint: replacement } },
      );
      setConfirmed(result.known);
      setVerification(result);
    } catch (cause) {
      setError(asRequestError(cause));
    } finally { setWorking(false); }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verification || !confirmed || !passwordInput.current) return;
    const password = passwordInput.current.value;
    passwordInput.current.value = "";
    setWorking(true);
    setError(null);
    try {
      onConnected(await api<SessionView>("/connection", { method: "POST", csrf, body: { token: verification.token, verified: confirmed, password } }));
    } catch (cause) {
      setVerification(null);
      setConfirmed(false);
      setError(asRequestError(cause));
    } finally { setWorking(false); }
  }

  const changed = error?.code === "HOST_KEY_CHANGED" ? error.details : null;
  return <>
    <Heading step="01 / Server access" title={en.titleConnect} intro={en.introConnect} />
    <div className="connect-grid">
      <section className="panel connect-form" aria-labelledby="connect-form-title">
        <div className="panel-head">
          <span className="panel-icon">{verification ? <Fingerprint size={20} /> : <KeyRound size={20} />}</span>
          <div><h2 id="connect-form-title">{verification ? "Verify your server" : "Server details"}</h2><p>Step {verification ? "2" : "1"} of 2</p></div>
        </div>
        <div className="panel-body">
          <Failure error={error}>
            {changed?.expected && changed.offered && <dl className="fingerprints"><div><dt>Saved fingerprint</dt><dd>{changed.expected}</dd></div><div><dt>New fingerprint</dt><dd>{changed.offered}</dd></div></dl>}
          </Failure>
          {!verification
            ? <form onSubmit={verify}>
              <label htmlFor="server-host">Server address</label>
              <input id="server-host" placeholder="IP address or hostname" value={host} maxLength={253} onChange={(e) => { setHost(e.target.value); setError(null); }} autoComplete="off" spellCheck={false} required />
              <label htmlFor="ssh-user">SSH username</label>
              <input id="ssh-user" placeholder="e.g. ubuntu" value={username} maxLength={64} onChange={(e) => { setUsername(e.target.value); setError(null); }} autoComplete="username" spellCheck={false} required />
              <details className="technical" open={port !== 22 ? true : undefined}>
                <summary><Settings2 size={16} aria-hidden /> Advanced settings</summary>
                <label htmlFor="ssh-port">SSH port</label>
                <input id="ssh-port" type="number" min={1} max={65535} value={port || ""} onChange={(e) => { setPort(Number(e.target.value)); setError(null); }} required />
                <p>Only password sign-in is supported in this version.</p>
              </details>
              <button type="submit" className="button primary" disabled={working}>{working ? "Checking…" : "Check server fingerprint"}<ArrowRight size={17} aria-hidden /></button>
            </form>
            : <form onSubmit={signIn}>
              <p className="body-copy">{verification.known ? "This matches the fingerprint you verified earlier." : "Compare this fingerprint with the one shown by your provider or test fixture. Continue only if they match."}</p>
              <code className="fingerprint">{verification.fingerprint}</code>
              {!verification.known && <label className="checkbox"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I verified that the fingerprint matches</label>}
              <label htmlFor="ssh-password">Server password</label>
              <input id="ssh-password" ref={passwordInput} type="password" autoComplete="off" disabled={!confirmed || working} required />
              <div className="actions">
                <button type="button" className="button quiet" disabled={working} onClick={() => { setVerification(null); setConfirmed(false); }}><ArrowLeft size={16} aria-hidden /> Back</button>
                <button type="submit" className="button primary" disabled={!confirmed || working}>{working ? "Connecting…" : "Connect server"}<ArrowRight size={17} aria-hidden /></button>
              </div>
            </form>}
          {changed?.offered && <form className="reverify" onSubmit={(event) => {
            const value = new FormData(event.currentTarget).get("newFingerprint");
            void verify(event, typeof value === "string" ? value.trim() : "");
          }}>
            <p>After checking with your provider or fixture, enter the new fingerprint from that trusted source.</p>
            <label htmlFor="new-fingerprint">Independently verified fingerprint</label>
            <input id="new-fingerprint" name="newFingerprint" placeholder="SHA256:…" spellCheck={false} required />
            <button className="button secondary" type="submit" disabled={working}>Review verified replacement</button>
          </form>}
        </div>
      </section>
      <aside className="connect-aside">
        <RackGraphic />
        <div className="privacy-note"><LockKeyhole size={20} aria-hidden /><div><h2>Your password stays private</h2><p>Mugambo uses it once over an encrypted SSH connection and never saves it. Your server’s fingerprint is saved so changes can be detected.</p></div></div>
      </aside>
    </div>
  </>;
}
