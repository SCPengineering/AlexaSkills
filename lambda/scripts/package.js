'use strict';

// Baut das Paket für die Lambda-Funktion: dist/claude-alexa-skill.zip
// Enthält index.js, src/ und die Laufzeit-Abhängigkeiten, aber keine Tests und keine .env:
// Einstellungen kommen in der Lambda-Funktion als Umgebungsvariablen.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const out = path.join(dist, 'claude-alexa-skill.zip');
const isWindows = process.platform === 'win32';

function run(command, args, cwd) {
  // Unter Windows sind npm und tar .cmd- bzw. .exe-Dateien; npm braucht dort eine Shell.
  execFileSync(command, args, { cwd, stdio: 'inherit', shell: isWindows && command === 'npm' });
}

function zipFolder(folder, target) {
  try {
    run('zip', ['-q', '-r', '-X', target, '.'], folder);
    return;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  // Ohne zip (Windows, macOS): bsdtar erkennt das Format an der Endung .zip.
  run('tar', ['-a', '-c', '-f', target, '-C', folder, '.'], folder);
}

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-alexa-'));
try {
  for (const name of ['index.js', 'package.json', 'package-lock.json']) {
    fs.copyFileSync(path.join(root, name), path.join(stage, name));
  }
  fs.cpSync(path.join(root, 'src'), path.join(stage, 'src'), { recursive: true });
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
  fs.mkdirSync(dist, { recursive: true });
  fs.rmSync(out, { force: true });
  zipFolder(stage, out);
  const size = fs.statSync(out).size;
  console.log(`Fertig: ${path.relative(process.cwd(), out)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
