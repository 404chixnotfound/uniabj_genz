// Fails if a shared package imports anything outside the shared packages.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
// package -> packages it may import from
const allowed = { shared: ['shared'], 'game-core': ['game-core', 'shared'] };

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const problems = [];
let checked = 0;
for (const [name, targets] of Object.entries(allowed)) {
  for (const file of walk(join(root, 'packages', name, 'src'))) {
    checked++;
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      const target = resolve(dirname(file), fileName);
      const ok =
        fileName.startsWith('.') &&
        targets.some((t) => target.startsWith(join(root, 'packages', t, 'src') + sep));
      if (!ok) problems.push(`${relative(root, file)} must not import "${fileName}"`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Boundaries OK (${checked} files).`);
