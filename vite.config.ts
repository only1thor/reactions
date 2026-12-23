import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Emits sw.js with the exact list of built files, so the whole game works offline. */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const hash = createHash('sha256');
      for (const f of Object.values(bundle)) hash.update(f.type === 'chunk' ? f.code : f.source);
      const publicFiles = readdirSync('public').filter((f) => f !== 'banner.png'); // link previews only
      for (const f of publicFiles) hash.update(readFileSync(`public/${f}`));
      const files = [...new Set(['./', 'index.html', ...Object.keys(bundle), ...publicFiles])];
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// Relative base, so it works at any path, including GitHub Pages' /<repo>/.
export default defineConfig({ base: './', plugins: [serviceWorker()] });
