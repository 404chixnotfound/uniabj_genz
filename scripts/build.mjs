// Builds dist/index.html as one self-contained file. `--serve` rebuilds on each reload.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = `${root}apps/web/`;

async function html() {
  const result = await build({
    entryPoints: [`${web}src/main.ts`], bundle: true, minify: true, format: 'iife', target: 'es2022', write: false,
  });
  const script = result.outputFiles[0].text.replaceAll('</script', '<\\/script');
  const style = await readFile(`${web}src/style.css`, 'utf8');
  const page = await readFile(`${web}index.html`, 'utf8');
  return page.replace('/*STYLE*/', () => style).replace('/*SCRIPT*/', () => script);
}

if (process.argv.includes('--serve')) {
  const port = Number(process.env.PORT) || 5173;
  createServer(async (_request, response) => {
    try {
      const body = await html();
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    } catch (error) {
      console.error(error);
      response.writeHead(500).end('Build failed. See terminal.');
    }
  }).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
} else {
  await mkdir(`${root}dist`, { recursive: true });
  const body = await html();
  await writeFile(`${root}dist/index.html`, body);
  console.log(`dist/index.html (${(body.length / 1024).toFixed(1)} KB)`);
}
