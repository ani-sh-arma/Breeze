import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcRenderer = path.join(root, 'src', 'renderer');
const distRenderer = path.join(root, 'dist', 'renderer');
const srcPreload = path.join(root, 'src', 'preload');
const distPreload = path.join(root, 'dist', 'preload');
const srcAssets = path.join(root, 'assets');
const distAssets = path.join(root, 'dist', 'assets');

function copyStatic(fromDir, toDir) {
  if (!fs.existsSync(fromDir)) return;
  fs.mkdirSync(toDir, { recursive: true });
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const src = path.join(fromDir, entry.name);
    const dst = path.join(toDir, entry.name);
    if (entry.isDirectory()) {
      copyStatic(src, dst);
    } else if (/\.(html|css|svg|png|json)$/i.test(entry.name)) {
      fs.copyFileSync(src, dst);
    }
  }
}

copyStatic(srcRenderer, distRenderer);
copyStatic(srcPreload, distPreload);
copyStatic(srcAssets, distAssets);
