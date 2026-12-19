// UTF-16 offsets and one-based line/column numbers. Paths are workspace-relative, with / separators.
export type Mode = 'changes' | 'staged' | 'file' | 'dependencies';
export interface CaptureOptions {
  mode: Mode;
  file?: string; // required in file mode
  overlays?: ReadonlyMap<string, string>;
  git?: string; // absolute trusted executable, defaults to git on PATH for CLI/tests
  signal?: AbortSignal;
}
export interface Source {
  path: string;
  before: string | null;
  after: string;
  baseline: 'known' | 'new' | 'unknown';
}
export interface Exclusion {
  path: string;
  reason: string;
}
export interface Snapshot {
  mode: Mode;
  digest: string;
  files: Source[];
  excluded: Exclusion[];
}
export interface PublicContract {
  path: string;
  functionName: string;
  allowed: string[];
}
export interface Policy {
  contracts: PublicContract[];
}
export interface Finding {
  id: string;
  rule: string;
  path: string;
  line: number;
  column: number;
  severity: 'high' | 'medium' | 'low';
  confidence: 'high' | 'medium' | 'low';
  status: 'introduced' | 'existing' | 'unknown';
  title: string;
  detail: string;
  evidence: string;
  remediation: string;
  fixable: boolean;
}
export interface Report {
  advisories?: {
    status: 'not-loaded' | 'checked' | 'partial' | 'unavailable';
    digest?: string;
    modified?: string;
    records: number;
    packages: number;
    matches: number;
  };
  digest: string;
  findings: Finding[];
  excluded: Exclusion[]; // include snapshot.excluded
  checks: string[]; // coverage labels
}
export interface Validation {
  passed: boolean;
  checks: string[];
  proposed?: string; // full modified text only if valid
  removal?: { start: number; end: number }; // exact UTF-16 span from the parser
}
