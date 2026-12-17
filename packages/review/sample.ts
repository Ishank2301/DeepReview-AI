import type { Snapshot, Policy } from '../contracts';
import { createHash } from 'node:crypto';

const path = 'src/profile.ts';
const before = [
  'interface Profile { id: string; name: string; internalNote: string }',
  'export function publicProfile(p: Profile) {',
  '  return { id: p.id, name: p.name };',
  '}',
].join('\n');
const after = before.replace('name: p.name', 'name: p.name, internalNote: p.internalNote');
const files: Snapshot['files'] = [{ path, before, after, baseline: 'known' }];
export const sample: Snapshot = {
  mode: 'file',
  digest: createHash('sha256')
    .update(JSON.stringify(['file', files, []]))
    .digest('hex'),
  files,
  excluded: [],
};
export const samplePolicy: Policy = {
  contracts: [{ path, functionName: 'publicProfile', allowed: ['id', 'name'] }],
};
