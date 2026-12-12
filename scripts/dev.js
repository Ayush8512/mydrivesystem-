import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const npxCmd = isWin ? 'npx.cmd' : 'npx';

const serverProc = spawn('node', ['server/index.js'], {
  stdio: 'inherit',
  shell: false,
});

const viteProc = spawn(npxCmd, ['vite'], {
  stdio: 'inherit',
  shell: isWin,
});

function shutdown() {
  serverProc.kill();
  viteProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
