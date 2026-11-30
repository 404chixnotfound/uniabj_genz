// Fails when code imports something its layer must not depend on.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const none = () => false;
const rules = [
  { dir: 'packages/shared/src', relative: ['packages/shared/src'], bare: none },
  { dir: 'packages/game-core/src', relative: ['packages/game-core/src', 'packages/shared/src'], bare: none },
  // The browser client must not reach into the server, and may not use Node built-ins or packages.
  { dir: 'apps/web/src', relative: ['apps/web', 'packages/shared/src', 'packages/game-core/src'], bare: none },
  // The server must not reach into the browser client, except for the dev world data file.
  {
    dir: 'apps/game-server/src',
    relative: ['apps/game-server', 'packages/shared/src', 'packages/game-core/src', 'apps/web/content'],
    bare: (name) => name === 'ws' || name.startsWith('node:'),
  },
];

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const problems = [];
let checked = 0;
for (const rule of rules) {
  for (const file of walk(join(root, rule.dir))) {
    checked++;
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) {
        if (!rule.bare(fileName)) problems.push(`${relative(root, file)} must not import "${fileName}"`);
        continue;
      }
      const target = resolve(dirname(file), fileName);
      if (!rule.relative.some((allowed) => target.startsWith(join(root, allowed) + sep))) {
        problems.push(`${relative(root, file)} must not import "${fileName}"`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Boundaries OK (${checked} files).`);
