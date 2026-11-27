export type Preset = "next" | "node";
export type Source = { repository: string; branch: string; directory: string };
export type SourceInspection = Source & { commit: string; preset: Preset; supported: Preset[]; packageManager: "npm"; name: string };
export type EnvInput = { name: string; value: string; secret: boolean };
export type DeploySettings = Source & { preset: Preset; port: number; healthPath: string };
export const deploySteps = ["preflight", "fetch", "build", "candidate", "health", "activate"] as const;
export type DeployStep = typeof deploySteps[number];
export type JobState = "queued" | "running" | "succeeded" | "failed" | "interrupted";
export type Job = { id: string; projectId: string | null; type: "deploy" | "docker"; state: JobState; step: DeployStep | null; error: string | null; createdAt: number };
export type JobEvent = { id: number; kind: "step" | "log" | "result"; text: string };
export type Release = { id: string; commit: string; image: string | null; state: "candidate" | "healthy" | "failed"; createdAt: number };
export type Project = { id: string; settings: DeploySettings; active: Release | null; deploys: Job[]; environment: { name: string; secret: boolean }[] };
export type DeploymentReadiness = {
  host: string; supported: boolean; architecture: string | null; git: boolean; availableBytes: number | null;
  docker: "ready" | "missing" | "blocked" | "unknown"; dockerVersion: string | null; canInstall: boolean;
  issues: ("unsupported-target" | "git-missing" | "disk-insufficient" | "disk-unknown" | "docker-missing" | "docker-blocked" | "docker-unknown")[];
};
