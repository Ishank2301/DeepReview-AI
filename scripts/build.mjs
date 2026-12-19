import { build } from 'esbuild';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
await Promise.all(['dist', 'media'].map((p) => mkdir(p, { recursive: true })));
const result = await build({
  metafile: true,
  entryPoints: {
    extension: 'apps/vscode/extension.ts',
    hook: 'packages/activity/hook.ts',
    cli: 'apps/cli/index.ts',
    worker: 'apps/vscode/worker.ts',
  },
  bundle: true,
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  external: ['vscode'],
  minify: true,
  legalComments: 'inline',
  logLevel: 'info',
});
await writeFile('dist/metafile.json', JSON.stringify(result.metafile));
await copyFile('docs/blueprint/contracts/session-S17.jsonl', 'media/session.jsonl');
await copyFile('node_modules/@jitl/quickjs-singlefile-cjs-release-sync/LICENSE', 'dist/QuickJS-LICENSE.txt');
await copyFile('node_modules/quickjs-emscripten-core/LICENSE', 'dist/QuickJS-core-LICENSE.txt');
await copyFile('node_modules/semver/LICENSE', 'dist/semver-LICENSE.txt');
for (const file of ['LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
  await copyFile('node_modules/typescript/' + file, 'dist/TypeScript-' + file);
}
