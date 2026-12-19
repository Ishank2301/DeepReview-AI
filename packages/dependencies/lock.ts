import { document, object, InvalidInput, type Location, type Obj } from './json';

export type LockedPackage = { name: string; version: string } & Location;
export const packageName = (name: string) =>
  name.length <= 214 && /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/i.test(name);

const semver: {
  valid: (value: string) => string | null;
  satisfies: (version: string, range: string) => boolean;
} = require('semver');
export function exactVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && /^\d/.test(value) && !!semver.valid(value);
}

// Restrict range parsing to short, ordinary version requests. Aliases, URLs,
// workspace references and custom ranges are compared as declarations only.
export function incompatible(spec: string, version: string) {
  const pin = spec.replace(/^[~^]/, '');
  return exactVersion(pin) && exactVersion(version) && !semver.satisfies(version, spec);
}

export function parseLock(text: string) {
  const doc = document(text, 4 * 1024 * 1024);
  const { lockfileVersion, packages } = doc.root;
  if (lockfileVersion !== 2 && lockfileVersion !== 3)
    throw new InvalidInput('Only npm lockfile versions 2 and 3 are supported');
  if (!object(packages)) throw new InvalidInput('Missing lockfile package table');
  if (Object.keys(packages).length > 10000 + Number(Object.hasOwn(packages, '')))
    throw new InvalidInput('Lockfile exceeds 10000 package entries');
  return { ...doc, packages };
}

export const gitSource = (spec: string) =>
  /^(?:git(?:\+[a-z]+)?:|ssh:|git@|github:|gitlab:|bitbucket:|gist:|[a-z0-9_-]+\/[a-z0-9_.-]+(?:#|$))/i.test(
    spec,
  ) || /^https?:\/\/[^?#]+\.git(?:[?#]|$)/i.test(spec);

export function installedName(key: string, pkg: Obj) {
  const marker = 'node_modules/';
  const start = key.lastIndexOf(marker);
  if (start < 0 || (start !== 0 && key[start - 1] !== '/')) return;
  const leaf = key.slice(start + marker.length);
  const name = Object.hasOwn(pkg, 'name') ? pkg.name : leaf;
  if (typeof name === 'string' && packageName(leaf) && packageName(name)) return name;
}

// For advisory matching only. Never expose resolution URLs, scripts, local paths,
// ranges or package metadata as part of the inventory.
export function identity(key: string, pkg: Obj) {
  if (pkg.link || !exactVersion(pkg.version)) return;
  const name = installedName(key, pkg);
  if (!name) return;
  if (
    pkg.resolved !== undefined &&
    (typeof pkg.resolved !== 'string' || !/^https?:\/\//i.test(pkg.resolved) || gitSource(pkg.resolved))
  )
    return;
  return { name, version: pkg.version };
}

export function lockedPackages(text: string): LockedPackage[] {
  const lock = parseLock(text);
  const result: LockedPackage[] = [];
  for (const [key, pkg] of Object.entries(lock.packages)) {
    if (!key || !object(pkg)) continue;
    const ref = identity(key, pkg);
    if (ref) result.push({ ...ref, ...lock.locate(pkg, 'version') });
  }
  return result;
}
