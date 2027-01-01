// A phone is confirmed on the opt-in page. `verify request --phone` takes
// --verify-by and hands its value to the service as `verifyBy`, as typed.
// After `opt-in-link-sent` the link stands on a line of its own; after the
// refusal `text_agreement_required` the link is the one line on standard
// output. Every other refusal is printed in the service's own sentence.
// Each case replays an answer recorded from the service
// (scripts/record-fixtures.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayServer, runCli, repoRoot, TEST_KEY } from './helpers.js';
import { MADE_UP_TOKEN, replaceLinkTokens, assertNoRealToken } from '../scripts/link-tokens.js';
import { isMadeUpPhone } from '../scripts/made-up-phone.js';

const fixture = (name) =>
  JSON.parse(readFileSync(join(repoRoot, 'tests', 'fixtures', `${name}.json`), 'utf8'));

async function replay(name, { json = false, argv } = {}) {
  const recorded = fixture(name);
  const server = await replayServer(recorded.response);
  try {
    const result = await runCli([...(argv ?? recorded.argv), ...(json ? ['--json'] : [])], {
      POMBITY_API_URL: server.url,
      POMBITY_API_KEY: TEST_KEY,
      POMBITY_TENANT_ID: recorded.tenant,
    });
    return { recorded, result, sent: server.received[0] };
  } finally {
    await server.close();
  }
}

// The form of a link: the page's address and a token of 64 hex characters.
const LINK = /^https:\/\/\S+#[0-9a-f]{64}$/;

test('--verify-by optInPage sends verifyBy and prints the link on a line of its own', async () => {
  const { recorded, result, sent } = await replay('verify-request-opt-in-page');

  assert.deepEqual(recorded.argv.slice(0, 2), ['verify', 'request']);
  assert.ok(recorded.argv.includes('--verify-by'));
  assert.equal(sent.body.verifyBy, 'optInPage');
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  const { link, expiresAt } = recorded.response.body;
  assert.match(link, LINK);
  assert.equal(
    result.stdout,
    `no code texted yet; the link is good until ${expiresAt}\n` +
      `${link}\n` +
      'give the link to the holder of the phone; the page texts the code after they agree\n',
  );
});

test('destination_opted_out: a code typed after a STOP is refused in the service\'s own sentence', async () => {
  const { recorded, result, sent } = await replay('verify-confirm-opted-out');

  assert.deepEqual(recorded.argv.slice(0, 2), ['verify', 'confirm']);
  assert.equal(sent.url, '/v1/verified-destinations/confirm');
  assert.equal(sent.body.code, '000000');
  assert.equal(recorded.response.body.code, 'destination_opted_out');
  assert.ok(recorded.response.status >= 400);
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `pombity: destination_opted_out: ${recorded.response.body.error}\n`);
  // The sentence itself, as the service wrote it for the recording's made-up phone.
  assert.equal(
    recorded.response.body.error,
    'The phone +14785550126 opted out by text after this code was sent. The code is no longer accepted, ' +
      'and the phone is not confirmed. The holder of the phone can text START to the sending number and ' +
      'then agree again, which texts a new code.',
  );
});

test('without --verify-by no verifyBy is sent, as before', async () => {
  const { sent } = await replay('verify-request');
  assert.equal('verifyBy' in sent.body, false);
});

test('text_agreement_required: the refusal on standard error, the link alone on standard output', async () => {
  const { recorded, result, sent } = await replay('verify-request-agreement-required');

  assert.equal('verifyBy' in sent.body, false);
  const body = recorded.response.body;
  assert.equal(body.code, 'text_agreement_required');
  assert.match(body.link, LINK);
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: text_agreement_required: ${body.error}\n`);
  assert.equal(result.stdout, `${body.link}\n`);
});

test('text_agreement_required with --json: standard output is the whole answer', async () => {
  const { recorded, result } = await replay('verify-request-agreement-required', { json: true });

  assert.equal(result.code, 3);
  assert.deepEqual(JSON.parse(result.stdout), recorded.response.body);
  assert.equal(typeof recorded.response.body.expiresAt, 'string');
});

for (const name of [
  'verify-request-opt-in-page-not-asked',
  'verify-request-verify-by-unknown',
  'verify-request-verify-by-email',
]) {
  test(`${name}: invalid_request in the service's sentence, and nothing on standard output`, async () => {
    const { recorded, result } = await replay(name);

    assert.equal(recorded.response.body.code, 'invalid_request');
    assert.equal(result.code, 3);
    assert.equal(result.stderr, `pombity: invalid_request: ${recorded.response.body.error}\n`);
    assert.equal(result.stdout, '');
  });
}

test('the value of --verify-by goes to the service as typed; the tool checks nothing', async () => {
  const { recorded, sent } = await replay('verify-request-verify-by-unknown');
  const typed = recorded.argv[recorded.argv.indexOf('--verify-by') + 1];

  assert.notEqual(typed, 'optInPage');
  assert.notEqual(typed, 'codeOnly');
  assert.equal(sent.body.verifyBy, typed);
});

test('--verify-by with --email is sent as typed and the service refuses it', async () => {
  const { sent } = await replay('verify-request-verify-by-email');

  assert.equal(typeof sent.body.email, 'string');
  assert.equal('phone' in sent.body, false);
  assert.equal(sent.body.verifyBy, 'optInPage');
});

test('a send to a phone that has not agreed: text_agreement_required, and no link line', async () => {
  const { recorded, result } = await replay('send-agreement-required');

  const body = recorded.response.body;
  assert.equal(body.code, 'text_agreement_required');
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: text_agreement_required: ${body.error}\n`);
  // A send makes no link, so this refusal carries none.
  assert.equal(body.link, undefined);
  assert.equal(result.stdout, '');
});

// What the tool does with an answer that is not as the service gives it.
async function madeUp(response, argv) {
  const server = await replayServer(response);
  try {
    return await runCli(argv, {
      POMBITY_API_URL: server.url, POMBITY_API_KEY: TEST_KEY, POMBITY_TENANT_ID: 'cli-dev-agreement',
    });
  } finally {
    await server.close();
  }
}
const ASK = ['verify', 'request', '--phone', '+14785550125', '--verify-by', 'optInPage'];

test('an answer opt-in-link-sent without a link or a time prints the answer whole, never the word undefined', async () => {
  for (const body of [
    { tenantId: 'cli-dev-agreement', status: 'opt-in-link-sent', expiresAt: '2026-01-01T00:00:00+00:00' },
    { tenantId: 'cli-dev-agreement', status: 'opt-in-link-sent', link: 'https://example.com/opt-in.html#' + 'ab'.repeat(32) },
    { tenantId: 'cli-dev-agreement', status: 'opt-in-link-sent', link: 7, expiresAt: null },
  ]) {
    const result = await madeUp({ status: 200, headers: { 'content-type': 'application/json' }, body }, ASK);
    assert.equal(result.code, 0);
    assert.ok(!result.stdout.includes('undefined'), result.stdout);
    assert.deepEqual(JSON.parse(result.stdout), body);
  }
});

test('the link of a refusal is printed only where it is text without white space, and only for text_agreement_required', async () => {
  const refuse = (body) => madeUp({ status: 400, headers: { 'content-type': 'application/json' }, body }, ASK);
  const link = 'https://example.com/opt-in.html#' + 'ab'.repeat(32);
  const text = { error: 'A made-up refusal.', code: 'text_agreement_required' };
  assert.equal((await refuse({ ...text, link })).stdout, link + '\n');
  for (const other of ['', 'two\nlines', 'a b', 7, null, { a: 1 }]) {
    assert.equal((await refuse({ ...text, link: other })).stdout, '', JSON.stringify(other));
  }
  // Another refusal that happened to carry a link prints none.
  const another = await refuse({ error: 'A made-up refusal.', code: 'invalid_request', link });
  assert.equal(another.stdout, '');
  assert.equal(another.code, 3);
});

test('--verify-by is a usage error on verify confirm and on verify remove', async () => {
  for (const argv of [
    ['verify', 'confirm', '--phone', '+14785550125', '--code', '123456', '--verify-by', 'optInPage'],
    ['verify', 'remove', '--phone', '+14785550125', '--verify-by', 'optInPage'],
  ]) {
    const result = await madeUp({ status: 200, headers: {}, body: {} }, argv);
    assert.equal(result.code, 2, argv.join(' '));
  }
});

test('every recorded answer and every snapshot passes the check that the recording script makes for a token', () => {
  // Every file is read with the script's own check: behind the address of
  // the opt-in page stands the made-up token or nothing, and no other long
  // token stands behind a "#" anywhere.
  let links = 0;
  for (const folder of ['fixtures', 'snapshots']) {
    for (const name of readdirSync(join(repoRoot, 'tests', folder))) {
      const text = readFileSync(join(repoRoot, 'tests', folder, name), 'utf8');
      assert.doesNotThrow(() => assertNoRealToken(text), `${folder}/${name}`);
      links += text.split('#' + MADE_UP_TOKEN).length - 1;
    }
  }
  assert.ok(links >= 4, 'the links of the two recorded answers and of their snapshots were to be found');
});

test('the recording replaces the token of a link, and refuses an answer in which anything else is left', () => {
  const real = 'f'.repeat(64);
  const page = 'https://example.com/opt-in.html';
  const replaced = replaceLinkTokens({ link: `${page}#${real}`, error: `Open ${page}#${real} first.` });
  assert.deepEqual(replaced, {
    link: `${page}#${MADE_UP_TOKEN}`, error: `Open ${page}#${MADE_UP_TOKEN} first.`,
  });
  // An answer without a link passes as it is.
  assert.deepEqual(replaceLinkTokens({ status: 'code-sent' }), { status: 'code-sent' });
  assert.deepEqual(replaceLinkTokens(null), null);
  for (const left of [
    `${page}#${real}ff`, // longer
    `${page}#${real.toUpperCase()}`, // another casing
    `${page}#${'Ab0_-'.repeat(9)}`, // another alphabet
    `${page}#${real.slice(0, 40)}`, // shorter
    `${page}?t=${real}`, // not behind a "#"
    `${page}%23${real}`,
    `https://example.com/agree#${'Ab0_-'.repeat(9)}`, // another page
    `https://example.com/agree#${real}x`,
  ]) {
    assert.throws(() => replaceLinkTokens({ link: left }), /was not replaced/, left);
  }
});

test('an answer opt-in-link-sent whose link is no single line is printed whole', async () => {
  for (const link of ['', 'two\nlines', 'a b']) {
    const body = { tenantId: 'cli-dev-agreement', status: 'opt-in-link-sent', link, expiresAt: '2026-01-01T00:00:00+00:00' };
    const result = await madeUp({ status: 200, headers: { 'content-type': 'application/json' }, body }, ASK);
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), body);
  }
});

test('the recording takes only a made-up phone: +1, an area code, 555, and 01 before the last two digits', () => {
  for (const phone of ['+14785550126', '+18335550100', '+12025550199']) {
    assert.equal(isMadeUpPhone(phone), true, phone);
  }
  for (const phone of ['+14785550226', '+14780000126', '+440000000000', '4785550126', '+1478555012', '', undefined]) {
    assert.equal(isMadeUpPhone(phone), false, String(phone));
  }
});

test('every phone in a recorded answer and in a snapshot is a made-up one', () => {
  for (const folder of ['fixtures', 'snapshots']) {
    for (const name of readdirSync(join(repoRoot, 'tests', folder))) {
      const text = readFileSync(join(repoRoot, 'tests', folder, name), 'utf8');
      // Written with a plus, or with %2B in a recorded path.
      for (const found of text.match(/(\+|%2B)\d{8,15}/gi) ?? []) {
        const phone = found.replace(/^%2B/i, '+');
        assert.equal(isMadeUpPhone(phone), true, `${folder}/${name}: ${phone}`);
      }
    }
  }
});

test('the recording script stops before its first call where a phone that it is given is not made up', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const name of ['RECORD_PHONE', 'RECORD_VERIFY_PHONE', 'RECORD_AGREEMENT_PHONE', 'RECORD_OPTED_OUT_PHONE']) {
    const run = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'record-fixtures.js')], {
      // No host stands at this address: a script that went on would fail on its first call instead.
      env: { PATH: process.env.PATH, RECORD_URL: 'http://127.0.0.1:9', RECORD_ADMIN_KEY: 'x', RECORD_SANDBOX_KEY: 'x', [name]: '+14780000126' },
      encoding: 'utf8',
    });
    assert.equal(run.status, 2, `${name}: ${run.stderr}`);
    assert.match(run.stderr, new RegExp(`${name} is not a made-up phone`));
  }
});

// A stand-in for the host, for the recording script alone: it answers every
// request with one body, or with what a function makes of the request, and
// keeps what was asked. The script is given a scratch folder to write into,
// which holds a copy of every recorded file (RECORD_FIXTURES_DIR). While the
// script takes that folder, no test writes a recorded file of this
// repository: a green run, a red run, and a run that is cut off leave them
// as they were, and no other test reads a file that is half written. A
// script that no longer took the folder would write the recorded files
// themselves: keeping() turns red for it and puts nothing back.
const fixturesFolder = join(repoRoot, 'tests', 'fixtures');
const everyRecordedFile = () =>
  Object.fromEntries(readdirSync(fixturesFolder).sort().map((name) => [name, readFileSync(join(fixturesFolder, name), 'utf8')]));
let scratchFolder = null;
const recordedFile = (name) => join(scratchFolder, `${name}.json`);
async function keeping(names, run) {
  const tracked = everyRecordedFile();
  scratchFolder = mkdtempSync(join(tmpdir(), 'pombity-recording-'));
  try {
    cpSync(fixturesFolder, scratchFolder, { recursive: true });
    await run(names.map((name) => readFileSync(recordedFile(name), 'utf8')));
    assert.deepEqual(everyRecordedFile(), tracked, 'no recorded file of the repository was written');
  } finally {
    rmSync(scratchFolder, { recursive: true, force: true });
    scratchFolder = null;
  }
}
async function recordingAgainst(body, only, more = {}) {
  assert.ok(scratchFolder, 'the recording script is started inside keeping() alone, which gives it the scratch folder');
  const { createServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(typeof body === 'function' ? body(req) : body));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const child = spawn(process.execPath, [join(repoRoot, 'scripts', 'record-fixtures.js')], {
      env: {
        PATH: process.env.PATH,
        RECORD_URL: `http://127.0.0.1:${server.address().port}`,
        RECORD_ADMIN_KEY: 'x',
        RECORD_SANDBOX_KEY: 'x',
        RECORD_ONLY: only,
        RECORD_FIXTURES_DIR: scratchFolder,
        ...more,
      },
    });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (part) => { stderr += part; });
    child.stdout.on('data', (part) => { stdout += part; });
    const status = await new Promise((ok) => child.on('close', ok));
    return { status, stderr, stdout, asked };
  } finally {
    await new Promise((ok) => server.close(ok));
  }
}

test('the recording script changes nothing at the host and writes nothing where the sending number that it reads is not made up', async () => {
  const names = ['verify-request-number-awaiting-approval', 'send-number-awaiting-approval'];
  await keeping(names, async (before) => {
    // A number that no carrier gives out, and that is not of the range kept for examples.
    const run = await recordingAgainst({ id: 'cli-dev', sendingNumber: '+18330000100' }, 'number-awaiting-approval$');
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /the sending number of cli-dev is not a made-up number/);
    assert.deepEqual(run.asked, ['GET /v1/tenants/cli-dev']);
    assert.deepEqual(names.map((name) => readFileSync(recordedFile(name), 'utf8')), before);
  });
});

test('the recording script writes no answer that holds a phone or a sending number that is not made up', async () => {
  await keeping(['keys-list'], async ([before]) => {
    for (const written of ['+18330000100', '%2B18330000100']) {
      const run = await recordingAgainst({ keys: [], note: `sent from ${written}` }, '^keys-list$');
      assert.equal(run.status, 2, run.stderr);
      assert.match(run.stderr, /keys-list: the answer holds a number that is not made up/);
      assert.equal(readFileSync(recordedFile('keys-list'), 'utf8'), before);
    }
  });
});

test('where the recording script refuses an answer in the middle of a step, it still puts back what it changed at the host', async () => {
  const names = ['verify-request-number-awaiting-approval', 'send-number-awaiting-approval'];
  await keeping(names, async () => {
    // The account's sending number is a made-up one; the answer to the send names one that is not.
    const run = await recordingAgainst((req) => {
      if (req.method === 'POST' && req.url === '/v1/messages') return { error: 'refused from +18330000100' };
      if (req.method === 'POST' && req.url === '/v1/keys') return { id: 'key-1', key: 'x' };
      return { id: 'cli-dev', sendingNumber: '+18335550100' };
    }, 'number-awaiting-approval$');
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /send-number-awaiting-approval: the answer holds a number that is not made up/);
    assert.deepEqual(run.asked.slice(-2), [
      'DELETE /v1/keys/key-1?tenantId=cli-dev',
      'PUT /v1/numbers/%2B18335550100',
    ]);
  });
});

test('the recording script asks the host for the GUID of the agreement text where it does not record that fixture with it', async () => {
  const names = ['verify-statement', 'verify-request-code-only-statement'];
  await keeping(names, async (before) => {
    const given = 'cd'.repeat(16);
    const run = await recordingAgainst(
      { tenantId: 'cli-dev-agreement', status: 'code-sent', statementGUID: given, statementCurrent: true },
      '^verify-request-code-only-statement$',
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.asked, [
      'GET /v1/opt-in-statement?tenantId=cli-dev-agreement',
      'POST /v1/verified-destinations',
    ]);
    // The request that is written names the GUID that this host gave, not the one of the file.
    const written = JSON.parse(readFileSync(recordedFile('verify-request-code-only-statement'), 'utf8'));
    assert.notEqual(JSON.parse(before[0]).response.body.statementGUID, given);
    assert.equal(written.request.body.statementGUID, given);
    assert.equal(written.argv[written.argv.indexOf('--statement-guid') + 1], given);
    assert.equal(readFileSync(recordedFile('verify-statement'), 'utf8'), before[0]);
  });
});

test('the recording script writes no fixture that holds the agreement text or names its GUID where the host shows no agreement text', async () => {
  // Every one of those fixtures, the one of the agreement text too: the host is asked once, before one of them
  // is written. (verify-request-code-only names no GUID and is recorded before that, with the opt-in page's.)
  // The selections: all of them at once, and alone each of the three that name no present GUID.
  const names = [
    'verify-statement', 'verify-request-code-only-statement', 'verify-request-code-only-statement-replaced',
    'verify-request-statement-guid-unknown', 'verify-request-statement-guid-alone',
    'verify-request-statement-guid-email', 'verify-request-code-only-not-asked',
  ];
  const all = '^verify-(statement$|request-(code-only|statement-guid)-)';
  assert.deepEqual(names.filter((name) => !new RegExp(all).test(name)), [], 'the first selection takes every one of them');
  for (const selection of [
    all, '^verify-statement$', '^verify-request-statement-guid-unknown$', '^verify-request-code-only-statement-replaced$',
  ]) {
    await keeping(names, async (before) => {
      const run = await recordingAgainst(
        { error: 'A made-up refusal.', code: 'not_found' }, selection, { RECORD_REPLACED_STATEMENT_GUID: 'ab'.repeat(16) },
      );
      assert.equal(run.status, 1, `${selection}: ${run.stderr}`);
      assert.match(run.stderr, /the sending number of cli-dev-agreement shows no agreement text/, selection);
      assert.deepEqual(run.asked, ['GET /v1/opt-in-statement?tenantId=cli-dev-agreement'], selection);
      assert.deepEqual(names.map((name) => readFileSync(recordedFile(name), 'utf8')), before, selection);
    });
  }
});

test('the recording script records the agreement text and the requests that name its GUID from one host, asked first for the GUID', async () => {
  const names = ['verify-statement', 'verify-request-code-only-statement'];
  await keeping(names, async () => {
    const given = 'ef'.repeat(16);
    const run = await recordingAgainst(
      { tenantId: 'cli-dev-agreement', status: 'code-sent', statementGUID: given, statementCurrent: true },
      '^verify-(statement|request-code-only-statement)$',
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.asked, [
      'GET /v1/opt-in-statement?tenantId=cli-dev-agreement',
      'GET /v1/opt-in-statement?tenantId=cli-dev-agreement',
      'POST /v1/verified-destinations',
    ]);
    assert.equal(JSON.parse(readFileSync(recordedFile('verify-statement'), 'utf8')).response.body.statementGUID, given);
    assert.equal(JSON.parse(readFileSync(recordedFile('verify-request-code-only-statement'), 'utf8')).request.body.statementGUID, given);
  });
});

test('the recording script leaves the fixture of a replaced agreement text as it is where it is given no replaced GUID', async () => {
  await keeping(['verify-request-code-only-statement-replaced'], async ([before]) => {
    const run = await recordingAgainst({ tenantId: 'cli-dev-agreement', status: 'code-sent' }, '^verify-request-code-only-statement-replaced$');
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.asked, []);
    assert.equal(readFileSync(recordedFile('verify-request-code-only-statement-replaced'), 'utf8'), before);
    // The script says so, as its head promises.
    assert.match(run.stdout, /^verify-request-code-only-statement-replaced: left as it is \(RECORD_REPLACED_STATEMENT_GUID is not set\)$/m);
  });
});

test('the recording script records the fixture of a replaced agreement text with the GUID that it is given, not with the present one', async () => {
  await keeping(['verify-request-code-only-statement-replaced'], async () => {
    const present = 'cd'.repeat(16);
    const replaced = 'ab'.repeat(16);
    const run = await recordingAgainst(
      { tenantId: 'cli-dev-agreement', status: 'code-sent', statementGUID: present, statementCurrent: false },
      '^verify-request-code-only-statement-replaced$',
      { RECORD_REPLACED_STATEMENT_GUID: replaced },
    );
    assert.equal(run.status, 0, run.stderr);
    // The host is asked for its agreement text first, as before every fixture that holds the
    // agreement text or names its GUID.
    assert.deepEqual(run.asked, [
      'GET /v1/opt-in-statement?tenantId=cli-dev-agreement',
      'POST /v1/verified-destinations',
    ]);
    const written = JSON.parse(readFileSync(recordedFile('verify-request-code-only-statement-replaced'), 'utf8'));
    // The request and the command: the phone of the agreement tenant, codeOnly, and the replaced GUID.
    assert.deepEqual(written.request, {
      method: 'POST',
      path: '/v1/verified-destinations',
      body: { tenantId: 'cli-dev-agreement', phone: '+14785550125', verifyBy: 'codeOnly', statementGUID: replaced },
    });
    assert.deepEqual(written.argv, [
      'verify', 'request', '--phone', '+14785550125', '--verify-by', 'codeOnly', '--statement-guid', replaced,
    ]);
    assert.equal(written.response.body.statementCurrent, false);
    assert.doesNotMatch(run.stdout, /left as it is \(RECORD_REPLACED_STATEMENT_GUID/);
  });
});
