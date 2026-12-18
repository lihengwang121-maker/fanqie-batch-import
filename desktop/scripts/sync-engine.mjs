// 把项目根的引擎（server.js / src / public / playwright-core / node.exe）同步到 Tauri 资源目录
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '..');
const target = path.join(desktopDir, 'src-tauri', 'engine');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

for (const fileName of ['server.js', 'package.json']) {
  fs.copyFileSync(path.join(rootDir, fileName), path.join(target, fileName));
}
copyDir(path.join(rootDir, 'src'), path.join(target, 'src'));
copyDir(path.join(rootDir, 'public'), path.join(target, 'public'));
copyDir(
  path.join(rootDir, 'node_modules', 'playwright-core'),
  path.join(target, 'node_modules', 'playwright-core'),
);

const nodeCandidates = [
  process.execPath,
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
  'C:\\Program Files\\nodejs\\node.exe',
];
const nodeBinary = nodeCandidates.find((candidate) =>
  candidate && path.basename(candidate).toLowerCase() === 'node.exe' && fs.existsSync(candidate));
if (!nodeBinary) throw new Error('未找到 node.exe，请确认已安装 Node.js');
fs.copyFileSync(nodeBinary, path.join(target, 'node.exe'));

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(target, 'engine.json'),
  JSON.stringify({ syncedAt: new Date().toISOString(), engineVersion: pkg.version || '1.0.0' }, null, 2),
);
console.log('engine synced ->', target);
