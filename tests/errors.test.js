// The exit-code contract: 0 success, 1 network/unexpected, 2 usage, 3 a named
// API refusal whose catalog code is surfaced on stderr (and in the --json
// body). Agents branch on these without parsing prose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { replayServer, runCli, TEST_KEY } from './helpers.js';

const env = (url) => ({
  POMBITY_API_URL: url,
  POMBITY_API_KEY: TEST_KEY,
  POMBITY_TENANT_ID: 'cli-dev',
});

test('a named API refusal exits 3 and surfaces the catalog code', async () => {
  const server = await replayServer({
    status: 400,
    body: { error: 'The monthly SMS cap is reached.', code: 'quota_exceeded', cap: 25, used: 25 },
  });
  try {
    const result = await runCli(['send', '--to', '+14785550123', '--body', 'hi', '--json'], env(server.url));
    assert.equal(result.code, 3);
    assert.ok(result.stderr.includes('quota_exceeded'), result.stderr);
    // --json passes the API's error body through untouched.
    const body = JSON.parse(result.stdout);
    assert.equal(body.code, 'quota_exceeded');
    assert.equal(body.cap, 25);
  } finally {
    await server.close();
  }
});

test('a 401 invalid_api_key exits 3 with the code', async () => {
  const server = await replayServer({
    status: 401,
    body: { error: 'A valid X-Api-Key header is required.', code: 'invalid_api_key' },
  });
  try {
    const result = await runCli(['usage'], env(server.url));
    assert.equal(result.code, 3);
    assert.ok(result.stderr.includes('invalid_api_key'), result.stderr);
  } finally {
    await server.close();
  }
});

test('a connection failure exits 1', async () => {
  // Port 9 (discard) refuses on loopback.
  const result = await runCli(['usage'], env('http://127.0.0.1:9'));
  assert.equal(result.code, 1);
});

test('an error response without a catalog code exits 1', async () => {
  const server = await replayServer({ status: 500, body: null });
  try {
    const result = await runCli(['usage'], env(server.url));
    assert.equal(result.code, 1);
  } finally {
    await server.close();
  }
});

test('an unknown command exits 2 with help pointer', async () => {
  const result = await runCli(['frobnicate'], env('http://127.0.0.1:9'));
  assert.equal(result.code, 2);
  assert.ok(result.stderr.includes('--help'), result.stderr);
});

test('keys without a subcommand exits 2', async () => {
  const result = await runCli(['keys'], env('http://127.0.0.1:9'));
  assert.equal(result.code, 2);
});

test('send without --to exits 2', async () => {
  const result = await runCli(['send', '--body', 'hi'], env('http://127.0.0.1:9'));
  assert.equal(result.code, 2);
  assert.ok(result.stderr.includes('--to'), result.stderr);
});

test('--help exits 0 and lists every command', async () => {
  const result = await runCli(['--help'], {});
  assert.equal(result.code, 0);
  for (const command of ['send', 'email', 'preview', 'consent', 'report', 'usage', 'keys', 'verify']) {
    assert.ok(result.stdout.includes(command), `help should list ${command}`);
  }
});

test('--version exits 0 and prints the package version', async () => {
  const result = await runCli(['--version'], {});
  assert.equal(result.code, 0);
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

// Exit code 1 has three causes, and standard error says which: no response
// came, a response carried no `code`, or the tool itself failed. The HTTP
// status is named where there is one. The README's sentence on exit code 1
// is held to these cases.
const listen = (server) =>
  new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${server.address().port}`)));
const close = (server) => new Promise((ok) => server.close(ok));

test('a response without a code: exit code 1, and standard error names the HTTP status, the method, and the path', async () => {
  for (const [status, body] of [
    [400, null],
    [400, { type: 'https://tools.ietf.org/html/rfc9110#section-15.5.1', title: 'Bad Request', status: 400 }],
    [400, { error: 'A made-up sentence without a code.' }],
    [400, { error: 'A made-up sentence.', code: 7 }],
    [404, null],
    [405, null],
    [415, null],
    [500, null],
    [502, { message: 'Bad Gateway' }],
    [503, null],
  ]) {
    const server = await replayServer({ status, body });
    try {
      const result = await runCli(['usage'], env(server.url));
      assert.equal(result.code, 1, String(status));
      assert.equal(
        result.stderr,
        `pombity: HTTP ${status} from GET /v1/usage?tenantId=cli-dev without a catalog error code\n`,
      );
      assert.equal(result.stdout, '');
    } finally {
      await server.close();
    }
  }
});

test('a response that is no JSON, as a host before the service gives it: exit code 1 with the HTTP status, with --json too', async () => {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('<html><body>The web app is stopped.</body></html>');
    });
  });
  const url = await listen(server);
  try {
    for (const more of [[], ['--json']]) {
      const result = await runCli(['send', '--to', '+14785550123', '--body', 'hi', ...more], env(url));
      assert.equal(result.code, 1);
      assert.equal(result.stderr, 'pombity: HTTP 403 from POST /v1/messages without a catalog error code\n');
      assert.equal(result.stdout, '');
    }
  } finally {
    await close(server);
  }
});

test('no response: exit code 1, and standard error says that the request failed and names no HTTP status', async () => {
  // Nothing listens on port 9 of this machine.
  const refused = await runCli(['usage'], env('http://127.0.0.1:9'));
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /^pombity: request failed: .+\n$/);
  assert.doesNotMatch(refused.stderr, /HTTP \d{3}/);
  assert.equal(refused.stdout, '');

  // A connection that is taken and closed before any response.
  const server = createTcpServer((socket) => socket.destroy());
  const url = await listen(server);
  try {
    const dropped = await runCli(['usage'], env(url));
    assert.equal(dropped.code, 1);
    assert.match(dropped.stderr, /^pombity: request failed: .+\n$/);
    assert.doesNotMatch(dropped.stderr, /HTTP \d{3}/);
    assert.equal(dropped.stdout, '');
  } finally {
    await close(server);
  }
});

test('the tool itself fails on a response that it cannot print: exit code 1, and standard error says unexpected', async () => {
  // A made-up response: HTTP 200 with a body that is not the one of the call.
  const server = await replayServer({ status: 200, body: {} });
  try {
    const result = await runCli(['usage'], env(server.url));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^pombity: unexpected: /);
    assert.equal(result.stdout, '');
  } finally {
    await server.close();
  }
});

test('exit code 1 is never the exit code of a refusal that carries a code, whatever its HTTP status', async () => {
  for (const status of [400, 401, 403, 404, 409, 429, 500, 502, 503]) {
    const server = await replayServer({ status, body: { error: 'A made-up refusal.', code: 'made_up_code' } });
    try {
      const result = await runCli(['usage'], env(server.url));
      assert.equal(result.code, 3, String(status));
      assert.equal(result.stderr, 'pombity: made_up_code: A made-up refusal.\n');
    } finally {
      await server.close();
    }
  }
});
