import { ChevronRight, Download, File, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, ShieldAlert, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { FileEntry, FileListing, SavedTarget } from "@mugambo/shared";
import { api, asRequestError, fileQuery, RequestError } from "./client";
import { en, formatBytes } from "./copy";
import { Failure, Heading, Progress } from "./ui";

type Action = { kind: "new" } | { kind: "rename" | "delete"; item: FileEntry };

export function FileManager({ csrf, target, path, maxBytes, navigate, onGone }: {
  csrf: string; target: SavedTarget; path: string; maxBytes: number; navigate: (path: string) => void; onGone: (error: RequestError) => void;
}) {
  const [listing, setListing] = useState<FileListing | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const [dialogError, setDialogError] = useState<RequestError | null>(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const lastTrigger = useRef<HTMLElement | null>(null);

  const handleError = useCallback((cause: unknown, inDialog = false) => {
    const issue = asRequestError(cause);
    if (issue.code === "DISCONNECTED" || issue.code === "OWNER_REQUIRED") onGone(issue);
    else if (inDialog) setDialogError(issue);
    else setError(issue);
  }, [onGone]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<FileListing>(`/files?${fileQuery(path)}`, { signal });
      if (!signal?.aborted) setListing(data);
    } catch (cause) {
      if (!signal?.aborted) handleError(cause);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [path, handleError]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (action && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [action]);

  function show(which: Action, caller: HTMLElement) {
    lastTrigger.current = caller;
    setDialogError(null);
    setAction(which);
  }

  async function sendFile(file: File) {
    setError(null);
    setStatus("");
    if (file.size > maxBytes) { setError(new RequestError("FILE_TOO_LARGE")); return; }
    setSaving(true);
    try {
      await api(`/files/upload?${fileQuery(path, file.name)}`, { method: "PUT", body: file, csrf });
      await load();
      setStatus(`Uploaded ${file.name}.`);
    } catch (cause) {
      handleError(cause);
    } finally { setSaving(false); }
  }

  async function mutate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    const name = new FormData(event.currentTarget).get("name");
    setSaving(true);
    setStatus("");
    setDialogError(null);
    try {
      if (action.kind === "new") {
        await api("/files/folder", { method: "POST", csrf, body: { path, name } });
        setStatus(`Created folder ${name}.`);
      } else if (action.kind === "rename") {
        await api("/files", { method: "PATCH", csrf, body: { path, name: action.item.name, newName: name } });
        setStatus(`Renamed ${action.item.name} to ${name}.`);
      } else {
        await api("/files", { method: "DELETE", csrf, body: { path, name: action.item.name, type: action.item.type, confirm: action.item.name } });
        setStatus(`Deleted ${action.item.name}.`);
      }
      dialog.current?.close();
      await load();
    } catch (cause) {
      handleError(cause, true);
    } finally { setSaving(false); }
  }

  const busy = loading || saving;
  const visible = listing?.path === path ? listing : null;
  const crumbs = path ? path.split("/") : [];
  const title = action?.kind === "new" ? "Create folder" : action?.kind === "rename" ? "Rename item" : "Preview deletion";
  return <>
    <Heading step="03 / Server workspace" title={en.titleFiles} intro={en.introFiles}>
      <div className="actions">
        <button type="button" className="button secondary" disabled={busy} onClick={(event) => show({ kind: "new" }, event.currentTarget)}><FolderPlus size={17} aria-hidden /> New folder</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => upload.current?.click()}><Upload size={17} aria-hidden /> Upload file</button>
        <input ref={upload} aria-label="Choose a file to upload" type="file" className="sr-only" tabIndex={-1} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void sendFile(file);
        }} />
      </div>
    </Heading>
    <Failure error={error} />
    <div role="status" aria-live="polite">{status && <p className="notice success">{status}</p>}</div>
    <section className="panel file-panel" aria-label={en.workspace} aria-busy={busy}>
      <div className="file-toolbar">
        <nav className="breadcrumbs" aria-label="Workspace path">
          <button type="button" disabled={busy || !path} aria-current={!path ? "location" : undefined} onClick={() => navigate("")}><FolderOpen size={17} aria-hidden />{en.workspace}</button>
          {crumbs.map((segment, index) => <span key={index}><ChevronRight size={14} aria-hidden /><button type="button" disabled={busy || index === crumbs.length - 1} aria-current={index === crumbs.length - 1 ? "location" : undefined} onClick={() => navigate(crumbs.slice(0, index + 1).join("/"))}>{segment}</button></span>)}
        </nav>
        <button type="button" className="icon-button" disabled={busy} aria-label="Refresh files" title="Refresh files" onClick={() => void load()}><RefreshCw size={17} aria-hidden /></button>
      </div>
      {saving ? <Progress>Working on your files…</Progress> : loading ? <Progress>Reading folder…</Progress> : null}
      {visible && visible.entries.length === 0 && <div className="empty"><FolderOpen size={26} /><h2>This folder is empty</h2><p>Upload a file or create a folder to get started.</p></div>}
      {visible && visible.entries.length > 0 && <div className="table-wrap"><table>
        <thead><tr><th scope="col">Name</th><th scope="col">Size</th><th scope="col">Last changed</th><th scope="col">Actions</th></tr></thead>
        <tbody>{visible.entries.map((entry) => <tr key={entry.name}>
          <th scope="row">
            {entry.type === "folder" ? <button type="button" className="file-name text-link" disabled={busy} onClick={() => navigate([path, entry.name].filter(Boolean).join("/"))}><Folder size={18} aria-hidden />{entry.name}</button> :
              <span className="file-name">{entry.type === "file" ? <File size={17} aria-hidden /> : <ShieldAlert size={17} aria-hidden />}{entry.name}{entry.type === "unsupported" && <small>Unsupported</small>}</span>}
          </th>
          <td>{entry.type === "file" ? formatBytes(entry.size) : "—"}</td>
          <td>{entry.modifiedAt ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.modifiedAt)) : "—"}</td>
          <td><div className="row-actions">
            {entry.type === "file" && !busy && <a className="icon-button" title="Download" aria-label={`Download ${entry.name}`} href={`/api/files/download?${fileQuery(path, entry.name)}`} download><Download size={16} aria-hidden /></a>}
            {entry.type !== "unsupported" && <>
              <button type="button" disabled={busy} className="icon-button" title="Rename" aria-label={`Rename ${entry.name}`} onClick={(event) => show({ kind: "rename", item: entry }, event.currentTarget)}><Pencil size={15} aria-hidden /></button>
              <button type="button" disabled={busy} className="icon-button danger-icon" title="Delete" aria-label={`Delete ${entry.name}`} onClick={(event) => show({ kind: "delete", item: entry }, event.currentTarget)}><Trash2 size={16} aria-hidden /></button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
      <div className="file-foot"><span>{visible ? `${visible.entries.length} ${visible.entries.length === 1 ? "item" : "items"}` : "Workspace"}</span><span>{formatBytes(maxBytes)} transfer limit per file</span></div>
    </section>
    <dialog ref={dialog} className="dialog" aria-labelledby="file-dialog-title" onClose={() => { setAction(null); lastTrigger.current?.focus(); }} onCancel={(event) => { if (saving) event.preventDefault(); }}>
      {action && <form onSubmit={mutate}>
        <div className="panel-head"><div><h2 id="file-dialog-title">{title}</h2><p>{en.workspace}</p></div><button type="button" disabled={saving} className="icon-button close-dialog" aria-label="Close dialog" onClick={() => dialog.current?.close()}><X size={18} aria-hidden /></button></div>
        <div className="panel-body">
          <Failure error={dialogError} />
          {action.kind === "delete" ? <div className="delete-preview">
            <p><strong>{action.item.name}</strong> will be permanently removed from <code>{target.host}:{target.port}</code>.</p>
            <p>Location <code>{path ? `~/.mugambo/workspace/${path}` : "~/.mugambo/workspace"}</code></p>
            <p>{action.item.type === "folder" ? "Only an empty folder can be deleted. Mugambo does not delete its contents." : "This can’t be undone in Mugambo."}</p>
          </div> : <><label htmlFor="item-name">{action.kind === "new" ? "Folder name" : "New name"}</label><input id="item-name" name="name" defaultValue={action.kind === "rename" ? action.item.name : ""} maxLength={255} required autoFocus /></>}
          <div className="actions dialog-actions">
            <button type="button" className="button secondary" disabled={saving} onClick={() => dialog.current?.close()} autoFocus={action.kind === "delete"}>Cancel</button>
            <button type="submit" className={`button ${action.kind === "delete" ? "danger" : "primary"}`} disabled={saving}>{saving ? "Saving…" : action.kind === "delete" ? "Delete permanently" : action.kind === "new" ? "Create folder" : "Save name"}</button>
          </div>
        </div>
      </form>}
    </dialog>
  </>;
}
