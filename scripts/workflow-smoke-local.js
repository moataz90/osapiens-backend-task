const { spawn } = require('child_process');
const http = require('http');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const STARTUP_TIMEOUT_MS = Number(process.env.STARTUP_TIMEOUT_MS || 45000);

function parseBaseUrl(url) {
  const parsed = new URL(url);
  return {
    hostname: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 80,
    path: '/',
  };
}

function waitForServer(url, timeoutMs) {
  const target = parseBaseUrl(url);
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Server did not become ready within ${timeoutMs}ms at ${url}`));
        return;
      }

      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.path,
          method: 'GET',
          timeout: 2000,
        },
        (res) => {
          res.resume();
          clearInterval(timer);
          resolve();
        }
      );

      req.on('error', () => {
        // Keep polling until timeout.
      });

      req.on('timeout', () => {
        req.destroy();
      });

      req.end();
    }, 500);
  });
}

async function run() {
  console.log(`Starting local server for smoke test at ${BASE_URL}...`);

  const server = spawn('npm', ['start'], {
    detached: true,
    stdio: 'inherit',
    env: process.env,
  });

  const stopServer = () => {
    if (!server.pid) {
      return;
    }

    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      try {
        process.kill(server.pid, 'SIGTERM');
      } catch {
        // Process already exited.
      }
    }
  };

  try {
    await waitForServer(BASE_URL, STARTUP_TIMEOUT_MS);
    console.log('Server is reachable. Running smoke test...');

    await new Promise((resolve, reject) => {
      const smoke = spawn('node', ['scripts/workflow-smoke-test.js'], {
        stdio: 'inherit',
        env: process.env,
      });

      smoke.on('exit', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Smoke test exited with code ${code}`));
        }
      });

      smoke.on('error', (error) => {
        reject(error);
      });
    });

    console.log('Local smoke test passed.');
  } finally {
    stopServer();
  }
}

run().catch((error) => {
  console.error('Local smoke test failed:', error.message || error);
  process.exit(1);
});
