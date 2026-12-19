import type { Finding } from '../contracts';
import { gitSource } from './lock';
import type { Location } from './json';

function rule(
  severity: Finding['severity'],
  title: string,
  detail: string,
  evidence: string,
  remediation: string,
) {
  return { severity, title, detail, evidence, remediation };
}

export const rules = {
  'insecure-transport': rule(
    'high',
    'Dependency uses an unencrypted transport',
    'The declared source could be modified in transit. No download was attempted.',
    'A dependency reference uses a plaintext network protocol.',
    'Use a trusted HTTPS or SSH source and verify the selected artifact.',
  ),
  'embedded-credentials': rule(
    'high',
    'Dependency URL includes user information',
    'A URL with user information may disclose credentials to anyone reading the repository.',
    'The source URL includes an HTTP user information component. Its value is withheld.',
    'Remove inline credentials. Use registry authentication settings and rotate any exposed secret.',
  ),
  'unpinned-git': rule(
    'medium',
    'Git dependency is not pinned to a full commit',
    'A later resolution could select a different revision.',
    'The Git source has no full commit identifier in the fragment.',
    'Review the intended revision and pin the source to its full commit identifier.',
  ),
  'floating-version': rule(
    'medium',
    'Dependency requests an unrestricted version',
    'A fresh resolution can select a new version independently of the current lockfile.',
    'A direct dependency uses latest, a wildcard or an empty range.',
    'Declare a reviewed version range and commit the generated lockfile.',
  ),
  'missing-integrity': rule(
    'medium',
    'Package artifact lacks an integrity value',
    'The lock entry does not record the content check expected for a registry or tarball artifact.',
    'The lock entry has no nonempty integrity field.',
    'Check the source and regenerate the lockfile with the trusted package manager.',
  ),
  'install-script': rule(
    'low',
    'Review an install lifecycle script',
    'An install can run package code depending on local settings. This is a capability signal only.',
    'A lifecycle script or the lockfile install-script flag is present. No command was run.',
    'Inspect the lifecycle behavior before allowing install scripts.',
  ),
  'manifest-drift': rule(
    'medium',
    'Manifest and lockfile disagree',
    'Dependency declarations or direct resolutions differ between the two files.',
    'A root dependency is missing, differs in its recorded request or has a mismatched exact version.',
    'Check the intended dependency, regenerate the npm lockfile and inspect both files together.',
  ),
};

export type Emit = (key: keyof typeof rules, location: Location, identity: string[]) => void;

export function source(spec: string, loc: Location, identity: string[], emit: Emit) {
  const value = spec.trim();
  if (/^(?:git\+http|http|git|ftp):\/\//i.test(value)) emit('insecure-transport', loc, identity);
  if (/^(?:git\+)?https?:\/\/[^/?#\s]+@/i.test(value)) emit('embedded-credentials', loc, identity);
  if (gitSource(value) && !/#(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value))
    emit('unpinned-git', loc, identity);
}
