import { AlertTriangle, Check, CircleDashed, CircleHelp, RefreshCw, Server } from "lucide-react";
import type { ReactNode } from "react";
import type { CheckStatus } from "@mugambo/shared";
import { RequestError } from "./client";
import { checkStates, messages } from "./copy";

export function Status({ status }: { status: CheckStatus }) {
  const Glyph = status === "passed" ? Check : status === "needs_action" ? CircleHelp : CircleDashed;
  return <span className={`check-pill ${status}`}><Glyph size={14} aria-hidden />{checkStates[status]}</span>;
}

export function Failure({ error, children }: { error: RequestError | null; children?: ReactNode }) {
  if (!error) return null;
  return <div className="notice error" role="alert"><AlertTriangle size={19} aria-hidden /><div><p>{messages[error.code]}</p>{children}</div></div>;
}

export function Progress({ children }: { children: ReactNode }) {
  return <p className="loading" role="status"><RefreshCw size={17} className="spin" aria-hidden />{children}</p>;
}

export function Heading({ step, title, intro, children }: { step: string; title: string; intro: string; children?: ReactNode }) {
  return <header className="heading">
    <div><div className="eyebrow"><span />{step}</div><h1>{title}</h1><p>{intro}</p></div>{children}
  </header>;
}

export function RackGraphic() {
  return <div className="rack-art" aria-hidden="true">
    <div className="rack-index"><span>FIG. 01</span><span>SSH LINK</span></div>
    <svg viewBox="0 0 330 220" fill="none">
      <defs><pattern id="rack-grid" width="17" height="17" patternUnits="userSpaceOnUse"><path d="M 17 0 H 0 V 17" stroke="currentColor" strokeOpacity=".13" /></pattern></defs>
      <rect width="330" height="220" fill="url(#rack-grid)" />
      <path d="M10 20h20m-10-10v20m280 170h20m-10-10v20M20 200h20m-10-10v20m270-190h20m-10-10v20" stroke="currentColor" strokeOpacity=".45" />
      <path d="M61 87h35M234 133h35M78 56v107m174-107v107" stroke="currentColor" strokeDasharray="3 4" />
      <path d="m102 75 63-36 63 36v73l-63 36-63-36z" fill="#242624" stroke="currentColor" strokeWidth="1.5" />
      <path d="m102 75 63 36 63-36m-63 36v73m-63-83 63 36 63-36m-126 23 63 36 63-36" stroke="currentColor" strokeWidth="1.4" />
      <path d="m112 91 13 7m-13 17 13 7m-13 17 13 7" stroke="#ffd34e" strokeWidth="3" strokeLinecap="round" />
      <path d="m212 93 6-3m-6 27 6-3m-6 27 6-3" stroke="#ffd34e" strokeWidth="3" strokeLinecap="round" />
      <path d="M164 19v15m-7-7h14m-7 163v16m-7-8h14" stroke="#ffd34e" strokeOpacity=".75" />
      <circle cx="61" cy="87" r="3" fill="#ffd34e"/><circle cx="269" cy="133" r="3" fill="#ffd34e"/>
    </svg>
    <span className="rack-caption"><Server size={14} /> One workstation · one server</span>
  </div>;
}
