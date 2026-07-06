const http = require('http');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const MAX_POLLS = Number(process.env.MAX_POLLS || 30);
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 1000);

function parseBaseUrl(url) {
  try {
    const parsed = new URL(url);
    return {
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 80,
      protocol: parsed.protocol,
    };
  } catch (error) {
    throw new Error(`Invalid BASE_URL: ${url}`);
  }
}

const base = parseBaseUrl(BASE_URL);

if (base.protocol !== 'http:') {
  throw new Error('This smoke test currently supports only http:// URLs.');
}

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: base.hostname,
        port: base.port,
        path,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let parsed = raw;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // Keep raw string response when body is not JSON.
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );

    req.on('error', (error) => {
      const details = [error.code, error.errno, error.syscall, error.address, error.port]
        .filter(Boolean)
        .join(' ');
      const message = error.message || details || 'unknown network error';
      reject(new Error(`Request ${method} ${path} failed: ${message}`));
    });

    if (payload) {
      req.write(payload);
    }

    req.end();
  });
}

function assert(condition, message, details) {
  if (!condition) {
    const suffix = details ? `\nDetails: ${JSON.stringify(details, null, 2)}` : '';
    throw new Error(`${message}${suffix}`);
  }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  console.log(`Running workflow smoke test against ${BASE_URL}`);

  const createPayload = {
    clientId: `smoke-${Date.now()}`,
    geoJson: {
      type: 'Polygon',
      coordinates: [[
        [-63.624885020050996, -10.311050368263523],
        [-63.624885020050996, -10.367865108370523],
        [-63.61278302732815, -10.367865108370523],
        [-63.61278302732815, -10.311050368263523],
        [-63.624885020050996, -10.311050368263523],
      ]],
    },
  };

  const created = await request('POST', '/analysis', createPayload);
  assert(created.status === 202, 'Expected POST /analysis to return 202.', created);
  assert(created.body && created.body.workflowId, 'Expected workflowId in create response.', created);

  const workflowId = created.body.workflowId;
  console.log(`Created workflow: ${workflowId}`);

  let latestStatus = null;
  for (let i = 0; i < MAX_POLLS; i += 1) {
    latestStatus = await request('GET', `/workflow/${workflowId}/status`);
    assert(latestStatus.status === 200, 'Expected status endpoint to return 200.', latestStatus);

    const state = latestStatus.body && latestStatus.body.status;
    console.log(`Poll ${i + 1}/${MAX_POLLS}: status=${state}, completed=${latestStatus.body.completedTasks}/${latestStatus.body.totalTasks}`);

    if (state === 'completed' || state === 'failed') {
      break;
    }

    await sleep(POLL_INTERVAL_MS);
  }

  assert(latestStatus && latestStatus.body, 'Expected status response body.');
  assert(latestStatus.body.status === 'completed', 'Expected workflow to complete successfully.', latestStatus);

  const results = await request('GET', `/workflow/${workflowId}/results`);
  assert(results.status === 200, 'Expected results endpoint to return 200 for completed workflow.', results);
  assert(results.body && results.body.finalResult, 'Expected finalResult in results response.', results);

  const finalResult = results.body.finalResult;
  const taskTypes = (finalResult.tasks || []).map((task) => task.taskType);

  assert(taskTypes.includes('polygonArea'), 'Expected polygonArea task in finalResult.', finalResult);
  assert(taskTypes.includes('analysis'), 'Expected analysis task in finalResult.', finalResult);
  assert(taskTypes.includes('reportGeneration'), 'Expected reportGeneration task in finalResult.', finalResult);

  console.log('Smoke test passed.');
}

run().catch((error) => {
  const message = error && error.message ? error.message : String(error);
  console.error('Smoke test failed:', message);
  if (message.includes('ECONNREFUSED')) {
    console.error('Hint: start the API server first with "npm start" or use "npm run smoke:workflow:local".');
  }
  if (error && error.stack) {
    console.error(error.stack);
  }
  process.exit(1);
});
