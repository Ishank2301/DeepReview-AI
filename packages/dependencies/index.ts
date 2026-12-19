import { createHash } from 'node:crypto';
import type { Finding, Report, Snapshot, Source, Exclusion } from '../contracts';
import { document, InvalidInput, object, type Obj, type Document } from './json';
import { incompatible, gitSource, identity, packageName, parseLock } from './lock';
import { rules, source, type Emit } from './rules';
export { lockedPackages, type LockedPackage } from './lock';

const MANIFEST = 'package.json',
  LOCK = 'package-lock.json';
const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
type Sections = Map<(typeof sections)[number], Record<string, string>>;
type Gap = (reason: string) => void;
const issueLimit = 200;
const unmatched =
  'Some links, local sources, Git references or unsupported entries could not be matched to pinned npm versions';

function declarations(doc: Document, root: Obj, gap: Gap, emit?: Emit): Sections {
  const groups: Sections = new Map();
  for (const field of sections) {
    const group = root[field];
    if (group === undefined) continue;
    if (!object(group) || Object.keys(group).length > 5000) {
      gap('Invalid or oversized root dependency group');
      continue;
    }
    let valid = true;
    for (const [name, spec] of Object.entries(group)) {
      if (!packageName(name) || typeof spec !== 'string' || spec.length > 4096) {
        valid = false;
        gap('Malformed or unsupported dependency declaration');
        continue;
      }
      if (emit) {
        const loc = doc.locate(group, name);
        const id = [field, name, spec];
        source(spec, loc, id, emit);
        if (field !== 'peerDependencies' && /^(?:latest|\*|x)?$/i.test(spec.trim()))
          emit('floating-version', loc, id);
      }
    }
    if (valid) groups.set(field, group as Record<string, string>);
  }
  return groups;
}

function scripts(doc: Document, emit: Emit, gap: Gap) {
  const group = doc.root.scripts;
  if (group === undefined) return;
  if (!object(group)) return gap('Malformed lifecycle script section');
  for (const key of ['preinstall', 'install', 'postinstall', 'prepare']) {
    const script = group[key];
    if (script === undefined) continue;
    if (typeof script !== 'string') gap('Malformed lifecycle script');
    else if (script.trim()) emit('install-script', doc.locate(group, key), ['scripts', key, script]);
  }
}

function packages(lock: ReturnType<typeof parseLock>, emit: Emit, gap: Gap) {
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue;
    if (!object(entry)) {
      gap('Invalid package entry');
      continue;
    }
    const loc = (field: string) => lock.locate(entry, field);
    if (entry.hasInstallScript === true)
      emit('install-script', loc('hasInstallScript'), [
        key,
        'hasInstallScript',
        typeof entry.version === 'string' ? entry.version : '',
      ]);
    const resolved = entry.resolved;
    if (typeof resolved === 'string') source(resolved, loc('resolved'), [key, resolved], emit);
    if (
      ['link', 'inBundle', 'hasInstallScript'].some(
        (f) => entry[f] !== undefined && typeof entry[f] !== 'boolean',
      ) ||
      (resolved !== undefined && typeof resolved !== 'string') ||
      (entry.integrity !== undefined && typeof entry.integrity !== 'string')
    )
      gap('Invalid dependency lock metadata');
    const ref = identity(key, entry);
    if (!ref) gap(unmatched);
    // Bundled, local and Git dependencies do not necessarily carry a separate
    // registry artifact checksum. npm can also omit registry resolution URLs.
    if (entry.link || entry.inBundle) continue;
    if (
      resolved === undefined
        ? !ref
        : typeof resolved !== 'string' || !/^https?:\/\//i.test(resolved) || gitSource(resolved)
    )
      continue;
    if (typeof entry.integrity !== 'string' || !entry.integrity.trim())
      emit('missing-integrity', loc(resolved === undefined ? 'version' : 'resolved'), [
        key,
        ref?.version ?? '',
        typeof resolved === 'string' ? resolved : '',
      ]);
  }
}

function drift(
  manifest: Document,
  declared: Sections,
  lock: ReturnType<typeof parseLock>,
  recorded: Sections,
  emit: Emit,
  emitLock: Emit,
) {
  for (const field of sections) {
    const spec = declared.get(field),
      locked = recorded.get(field);
    if (spec) {
      for (const [name, requested] of Object.entries(spec)) {
        const installed = lock.packages['node_modules/' + name];
        const actual = object(installed) && typeof installed.version === 'string' ? installed.version : '';
        const stated = locked && Object.hasOwn(locked, name) ? locked[name] : undefined;
        const required =
          field === 'devDependencies' ||
          (field === 'dependencies' && !Object.hasOwn(declared.get('optionalDependencies') ?? {}, name));
        if (
          stated !== requested ||
          (required && (!object(installed) || (!installed.link && incompatible(requested, actual))))
        ) {
          emit('manifest-drift', manifest.locate(spec, name), [field, name, requested, stated ?? '', actual]);
        }
      }
    }
    if (locked)
      for (const [name, version] of Object.entries(locked)) {
        if (!spec || !Object.hasOwn(spec, name))
          emitLock('manifest-drift', lock.locate(locked, name), [field, name, version]);
      }
  }
}

// Scan each side independently so a broken baseline cannot suppress current
// findings. Retain only bounded, constant messages and hashed identities.
function scan(files: Source[], prior: boolean, accept: (finding: Finding) => void) {
  const exclusions: Exclusion[] = [];
  const unreliable = new Set<string>();
  const gap =
    (path: string): Gap =>
    (reason) => {
      // An unsupported advisory identity is a coverage gap, but other package
      // entries in a parsed lockfile remain comparable against their baseline.
      if (reason !== unmatched) unreliable.add(path);
      if (!exclusions.some((e) => e.path === path && e.reason === reason)) exclusions.push({ path, reason });
    };
  const emit =
    (path: string): Emit =>
    (key, location, identity) => {
      const rule = 'dependency.' + key;
      const id = createHash('sha256')
        .update(JSON.stringify([path, rule, identity]))
        .digest('hex');
      accept({
        path,
        id,
        rule,
        ...rules[key],
        ...location,
        confidence: 'high',
        status: 'unknown',
        fixable: false,
      });
    };
  function parse<T>(path: string, read: (s: string) => T) {
    const matches = files.filter((f) => f.path === path);
    if (matches.length !== 1) {
      gap(path)(matches.length ? 'Duplicate root dependency input' : 'Root dependency file unavailable');
      return;
    }
    const input = matches[0];
    if (prior && input.baseline === 'new') return;
    if (prior && (input.baseline !== 'known' || input.before === null)) {
      unreliable.add(path);
      return;
    }
    try {
      return read(prior ? input.before! : input.after);
    } catch (error) {
      gap(path)(error instanceof InvalidInput ? error.message : 'Unable to parse dependency data safely');
    }
  }
  const manifest = parse(MANIFEST, (text) => document(text, 256 * 1024));
  const lock = parse(LOCK, parseLock);
  const declared = manifest && declarations(manifest, manifest.root, gap(MANIFEST), emit(MANIFEST));
  if (manifest) scripts(manifest, emit(MANIFEST), gap(MANIFEST));
  if (lock) {
    const root = lock.packages[''];
    if (!object(root)) gap(LOCK)('The root package descriptor is missing or invalid');
    else {
      const recorded = declarations(lock, root, gap(LOCK));
      if (manifest && declared && !unreliable.size)
        drift(manifest, declared, lock, recorded, emit(MANIFEST), emit(LOCK));
    }
    packages(lock, emit(LOCK), gap(LOCK));
  }
  return { exclusions, unreliable };
}

export function reviewDependencies(snapshot: Snapshot): Report {
  const excluded = snapshot.excluded.slice();
  const baseline = new Set<string>();
  const before = scan(snapshot.files, true, (f) => baseline.add(f.id));
  const buckets: Finding[][] = Array.from({ length: 4 }, () => []);
  let count = 0;
  const after = scan(snapshot.files, false, (f) => {
    const uncertain =
      before.unreliable.has(f.path) || (f.rule === 'dependency.manifest-drift' && before.unreliable.size > 0);
    f.status = baseline.has(f.id) ? 'existing' : uncertain ? 'unknown' : 'introduced';
    const bucket =
      buckets[f.severity === 'high' ? (f.status === 'introduced' ? 0 : 1) : f.severity === 'medium' ? 2 : 3];
    if (bucket.length < issueLimit) bucket.push(f);
    count++;
  });
  for (const item of after.exclusions)
    if (!excluded.some((e) => e.path === item.path && e.reason === item.reason)) excluded.push(item);
  for (const item of before.exclusions)
    if (snapshot.files.some((f) => f.path === item.path && f.baseline === 'known'))
      excluded.push({ path: item.path, reason: 'Baseline • ' + item.reason });
  if (count > issueLimit) excluded.push({ path: '*', reason: 'Dependency finding limit reached' });
  const checks = [
    'npm sources and version pins',
    'Install lifecycle metadata',
    'Lockfile integrity presence',
    'Root dependency declarations',
  ];
  return { digest: snapshot.digest, checks, findings: buckets.flat().slice(0, issueLimit), excluded };
}
