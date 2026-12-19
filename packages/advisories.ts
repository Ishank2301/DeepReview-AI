import { createHash } from 'node:crypto';
import type { Finding, Report, Snapshot } from './contracts';
import { lockedPackages, reviewDependencies, type LockedPackage } from './dependencies';
import { document as boundedDocument } from './dependencies/json';

// Use the pinned npm implementation for prereleases and build identifiers.
const semver: {
  valid: (v: string) => string | null;
  compare: (a: string, b: string) => number;
} = require('semver');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Entry = Record<string, unknown>;
const object = (x: unknown): x is Entry => !!x && typeof x === 'object' && !Array.isArray(x);
const version = (x: unknown): x is string =>
  typeof x === 'string' && /^\d/.test(x) && x.length <= 128 && !!semver.valid(x);
type Interval = { start: string; end?: string; inclusive?: boolean };
type Advisory = { id: string; exact: Set<string>; ranges: Interval[] };
type Summary = NonNullable<Report['advisories']>;
const lock = 'package-lock.json';

// OSV SEMVER events describe successive intervals. A fixed or limit version
// is exclusive, last_affected is inclusive and introduced "0" has no lower bound.
function intervals(raw: unknown): Interval[] {
  if (
    !object(raw) ||
    raw.type !== 'SEMVER' ||
    !Array.isArray(raw.events) ||
    !raw.events.length ||
    raw.events.length > 1024 ||
    raw.database_specific !== undefined
  )
    throw new Error();
  const result: Interval[] = [];
  let open: Interval | undefined;
  for (const event of raw.events) {
    if (!object(event) || Object.keys(event).length !== 1) throw new Error();
    const [kind, value] = Object.entries(event)[0];
    if (kind === 'introduced') {
      if (open || (value !== '0' && !version(value))) throw new Error();
      const prev = result.at(-1);
      if (prev?.end && (value === '0' || semver.compare(prev.end, value) > 0)) throw new Error();
      open = { start: value };
    } else {
      if (
        !open ||
        !version(value) ||
        !['fixed', 'last_affected', 'limit'].includes(kind) ||
        (open.start !== '0' && semver.compare(open.start, value) > 0)
      )
        throw new Error();
      result.push({ ...open, end: value, inclusive: kind === 'last_affected' });
      open = undefined;
    }
  }
  if (open) result.push(open);
  return result;
}

function indexCatalog(body: string, summary: Summary) {
  if (!body || Buffer.byteLength(body) > 16 * 1024 * 1024) throw new Error();
  const envelope = boundedDocument(
    '{"records":' + body.replace(/^\uFEFF/, '') + '}',
    16 * 1024 * 1024 + 16,
  ).root;
  if (Object.keys(envelope).length !== 1) throw new Error();
  const raw: unknown = envelope.records;
  const records = Array.isArray(raw) ? raw : [raw];
  if (!records.length || records.length > 10000) throw new Error();
  const byName = new Map<string, Advisory[]>();
  const ids = new Set<string>();
  let modified = 0;
  for (const item of records) {
    if (
      !object(item) ||
      typeof item.id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{1,95}$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.modified !== 'string' ||
      !/^\d{4}-\d\d-\d\dT/.test(item.modified) ||
      !Number.isFinite(Date.parse(item.modified)) ||
      Date.parse(item.modified) > Date.now() + 300000
    )
      throw new Error();
    ids.add(item.id);
    if (item.withdrawn != null) continue;
    if (!Array.isArray(item.affected)) throw new Error();
    let npm = false;
    for (const a of item.affected) {
      if (!object(a) || !object(a.package)) {
        summary.status = 'partial';
        continue;
      }
      if (a.package.ecosystem !== 'npm') continue;
      const name = a.package.name;
      if (typeof name !== 'string' || !name || name.length > 214) throw new Error();
      const exact = new Set<string>(),
        ranges: Interval[] = [];
      if (a.versions !== undefined) {
        if (!Array.isArray(a.versions)) throw new Error();
        for (const v of a.versions) {
          if (version(v)) exact.add(semver.valid(v)!);
          else summary.status = 'partial';
        }
      }
      if (a.ranges !== undefined) {
        if (!Array.isArray(a.ranges)) throw new Error();
        for (const range of a.ranges) {
          try {
            ranges.push(...intervals(range));
          } catch {
            summary.status = 'partial';
          }
        }
      }
      if (!exact.size && !ranges.length) {
        summary.status = 'partial';
        continue;
      }
      const list = byName.get(name) ?? [];
      list.push({ id: item.id, exact, ranges });
      byName.set(name, list);
      npm = true;
    }
    if (npm) {
      summary.records++;
      modified = Math.max(modified, Date.parse(item.modified));
    }
  }
  if (!summary.records) throw new Error();
  summary.modified = new Date(modified).toISOString();
  return byName;
}

function match(catalog: Map<string, Advisory[]>, packages: LockedPackage[]) {
  const hits = new Map<string, { pkg: LockedPackage; id: string }>();
  let budget = 250000;
  for (const pkg of packages) {
    if (!version(pkg.version)) throw new Error();
    const v = semver.valid(pkg.version)!;
    for (const advisory of catalog.get(pkg.name) ?? []) {
      budget -= 1 + advisory.ranges.length;
      if (budget < 0) throw new Error();
      const affected =
        advisory.exact.has(v) ||
        advisory.ranges.some(
          (r) =>
            (r.start === '0' || semver.compare(v, r.start) >= 0) &&
            (!r.end || semver.compare(v, r.end) < (r.inclusive ? 1 : 0)),
        );
      if (!affected) continue;
      const key = JSON.stringify([pkg.name, pkg.version, advisory.id]);
      if (!hits.has(key)) hits.set(key, { pkg, id: advisory.id });
      if (hits.size > 10000) throw new Error();
    }
  }
  return hits;
}

export function dependencyReport(snapshot: Snapshot, body?: string): Report {
  const report = reviewDependencies(snapshot);
  const summary: Summary = {
    status: body === undefined ? 'not-loaded' : 'checked',
    packages: 0,
    records: 0,
    matches: 0,
  };
  report.advisories = summary;
  const missing = (reason: string) => {
    report.excluded.push({ path: lock, reason });
    return report;
  };
  if (body === undefined)
    return missing('Known advisories unscanned. Select a local OSV JSON file to check pinned versions.');
  const source = snapshot.files.find((f) => f.path === lock);
  summary.digest = sha(body);
  try {
    if (!source) throw new Error();
    const catalog = indexCatalog(body, summary);
    const pkgs = lockedPackages(source.after);
    summary.packages = pkgs.length;
    const hits = match(catalog, pkgs);
    let prior: Set<string> | undefined;
    if (source.baseline === 'new') prior = new Set();
    else if (source.before !== null) {
      try {
        prior = new Set(match(catalog, lockedPackages(source.before)).keys());
      } catch {
        summary.status = 'partial';
      }
    }
    const advisories: Finding[] = [];
    for (const [key, { pkg, id }] of hits) {
      advisories.push({
        id: sha('dependency.osv/' + key),
        rule: 'dependency.osv',
        severity: 'high',
        confidence: 'medium',
        path: lock,
        line: pkg.line,
        column: pkg.column,
        fixable: false,
        status: prior ? (prior.has(key) ? 'existing' : 'introduced') : 'unknown',
        title: 'Locked version matches ' + id,
        detail: 'A local advisory lists this package version. Reachability and impact require review.',
        evidence: pkg.name + '@' + pkg.version + ' · ' + id,
        remediation: 'Confirm the advisory against the package source and test a supported patched release.',
      });
    }
    summary.matches = advisories.length;
    const combined = advisories.concat(report.findings);
    combined.sort(
      (a, b) =>
        Number(b.severity === 'high' && b.status === 'introduced') -
        Number(a.severity === 'high' && a.status === 'introduced'),
    );
    if (combined.length > 200) {
      summary.status = 'partial';
      report.excluded.push({ path: lock, reason: 'Dependency finding limit reached' });
    }
    report.findings = combined.slice(0, 200);
    report.checks.push('Offline npm advisory matching · supplied OSV records only');
    if (summary.status === 'partial')
      return missing('Some advisory ranges, baselines or results could not be checked.');
    return report;
  } catch {
    summary.status = 'unavailable';
    return missing('Advisory check unavailable. Verify the npm lock and local OSV data format and limits.');
  }
}
