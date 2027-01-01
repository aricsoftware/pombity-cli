// A person agrees to texts on the account's own page. `verify statement`
// asks the service for the agreement text of the account's sending number
// and prints four lines and then the words. `verify request` takes
// --statement-guid and hands its value to the service as `statementGUID`,
// as typed. Where the response says that the agreement text is not the
// current one, a second line says what to do. The tool checks nothing
// itself: every refusal is the service's, in its own sentence, with exit
// code 3. Each case replays a response recorded from the service
// (scripts/record-fixtures.js), but for the cases that say they make one up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayServer, runCli, repoRoot, TEST_KEY } from './helpers.js';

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
    return { recorded, result, sent: server.received[0], requests: server.received.length };
  } finally {
    await server.close();
  }
}

// A response that no host gave, for what cannot be recorded.
async function madeUp(response, argv) {
  const server = await replayServer(response);
  try {
    const result = await runCli(argv, {
      POMBITY_API_URL: server.url, POMBITY_API_KEY: TEST_KEY, POMBITY_TENANT_ID: 'cli-dev-agreement',
    });
    return { result, sent: server.received[0], requests: server.received.length };
  } finally {
    await server.close();
  }
}

const HELP =
  'Verified destinations (a phone number or an email address): pombity verify statement ; request --phone <p> [--verify-by optInPage|codeOnly] [--statement-guid <GUID>] | --email <e> ; confirm --phone <p> | --email <e> --code <c> ; list ; remove --phone <p> | --email <e>';
const NOT_CURRENT =
  'the agreement text is not the current one: run "pombity verify statement" before the next person sees your page';
// The form in which the service writes the GUID of an agreement text.
const GUID = /^[0-9a-f]{32}$/;

// --- pombity verify statement ---

test('verify statement asks for the agreement text of the account and prints four lines and then the words', async () => {
  const { recorded, result, sent, requests } = await replay('verify-statement');

  assert.deepEqual(recorded.argv, ['verify', 'statement']);
  assert.equal(requests, 1);
  assert.equal(sent.method, 'GET');
  assert.equal(sent.url, '/v1/opt-in-statement?tenantId=cli-dev-agreement');
  assert.equal(sent.body, null);
  const body = recorded.response.body;
  assert.deepEqual(Object.keys(body).sort(), [
    'privacyUrl', 'sendingNumber', 'statement', 'statementGUID', 'tenantId', 'termsUrl',
  ]);
  assert.match(body.statementGUID, GUID);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(
    result.stdout,
    `statement ${body.statementGUID}\n` +
      `texts come from ${body.sendingNumber}\n` +
      `terms ${body.termsUrl}\n` +
      `privacy ${body.privacyUrl}\n` +
      `${body.statement}\n`,
  );
  assert.equal(result.stdout.split('\n').length, 6, 'four lines, the words on one line, and the end of the last line');
});

test('verify statement prints the words exactly as they came: white space at their ends, a line break, and two spaces inside', async () => {
  const body = {
    ...fixture('verify-statement').response.body,
    statement: '  A made-up agreement text with two spaces in front,\na line break inside,  two spaces in the middle, and a space behind. ',
  };
  const { result } = await madeUp({ status: 200, body }, ['verify', 'statement']);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    result.stdout,
    `statement ${body.statementGUID}\n` +
      `texts come from ${body.sendingNumber}\n` +
      `terms ${body.termsUrl}\n` +
      `privacy ${body.privacyUrl}\n` +
      `${body.statement}\n`,
  );
});

test('verify statement --json prints the response to the API call as it came', async () => {
  const { recorded, result } = await replay('verify-statement', { json: true });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, JSON.stringify(recorded.response.body, null, 2) + '\n');
});

test('verify statement on a sending number that does not ask: not_found in the service\'s sentence, exit code 3', async () => {
  const { recorded, result, sent } = await replay('verify-statement-not-asked');

  assert.equal(sent.url, '/v1/opt-in-statement?tenantId=cli-dev');
  assert.equal(recorded.response.status, 404);
  assert.equal(recorded.response.body.code, 'not_found');
  assert.equal(
    recorded.response.body.error,
    'The sending number of this account does not ask for the agreement, so this call shows no agreement text.',
  );
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: not_found: ${recorded.response.body.error}\n`);
  assert.equal(result.stdout, '');

  const withJson = await replay('verify-statement-not-asked', { json: true });
  assert.equal(withJson.result.code, 3);
  assert.deepEqual(JSON.parse(withJson.result.stdout), recorded.response.body);
});

test('verify statement takes the common options alone', async () => {
  const body = fixture('verify-statement').response.body;
  const other = await madeUp({ status: 200, body }, ['verify', 'statement', '--tenant', 'another-account']);
  assert.equal(other.result.code, 0, other.result.stderr);
  assert.equal(other.sent.url, '/v1/opt-in-statement?tenantId=another-account');

  for (const more of [
    ['--phone', '+14785550125'],
    ['--email', 'dana@example.com'],
    ['--verify-by', 'codeOnly'],
    ['--statement-guid', body.statementGUID],
    ['--code', '123456'],
  ]) {
    const refused = await madeUp({ status: 200, body }, ['verify', 'statement', ...more]);
    assert.equal(refused.result.code, 2, more.join(' '));
    assert.equal(refused.requests, 0, more.join(' '));
    assert.equal(refused.result.stdout, '');
  }
});

test('a response to verify statement that lacks one of its five values is printed whole, never the word undefined', async () => {
  const whole = fixture('verify-statement').response.body;
  for (const field of ['statementGUID', 'sendingNumber', 'termsUrl', 'privacyUrl', 'statement']) {
    for (const value of [undefined, null, 7]) {
      const body = { ...whole, [field]: value };
      if (value === undefined) delete body[field];
      const { result } = await madeUp({ status: 200, body }, ['verify', 'statement']);
      assert.equal(result.code, 0, `${field}: ${result.stderr}`);
      assert.ok(!result.stdout.includes('undefined'), result.stdout);
      assert.deepEqual(JSON.parse(result.stdout), body, field);
      // In the form of --json: one value a line, two spaces in.
      assert.equal(result.stdout, JSON.stringify(body, null, 2) + '\n', field);
    }
  }
});

test('a value of the four lines that is not one piece of text without white space: the response is printed whole', async () => {
  const whole = fixture('verify-statement').response.body;
  for (const field of ['statementGUID', 'sendingNumber', 'termsUrl', 'privacyUrl']) {
    for (const value of ['', 'a b', 'two\nlines']) {
      const body = { ...whole, [field]: value };
      const { result } = await madeUp({ status: 200, body }, ['verify', 'statement']);
      assert.equal(result.code, 0, `${field}: ${result.stderr}`);
      assert.deepEqual(JSON.parse(result.stdout), body, `${field} ${JSON.stringify(value)}`);
      assert.equal(result.stdout, JSON.stringify(body, null, 2) + '\n', `${field} ${JSON.stringify(value)}`);
    }
  }
  // The words are printed as they came, over as many lines as they have.
  const body = { ...whole, statement: 'First line of made-up words.\nSecond line.' };
  const { result } = await madeUp({ status: 200, body }, ['verify', 'statement']);
  assert.equal(
    result.stdout,
    `statement ${whole.statementGUID}\ntexts come from ${whole.sendingNumber}\nterms ${whole.termsUrl}\nprivacy ${whole.privacyUrl}\nFirst line of made-up words.\nSecond line.\n`,
  );
});

// --- pombity verify request --verify-by codeOnly --statement-guid <GUID> ---

test('--verify-by codeOnly without --statement-guid: the service refuses it with missing_field, and the tool passes the refusal on', async () => {
  const { recorded, result, sent } = await replay('verify-request-code-only');

  assert.deepEqual(sent.body, { tenantId: 'cli-dev-agreement', phone: '+14785550125', verifyBy: 'codeOnly' });
  assert.equal(recorded.response.status, 400);
  assert.equal(recorded.response.body.code, 'missing_field');
  assert.equal(recorded.response.body.error, 'statementGUID is required when verifyBy is codeOnly.');
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: missing_field: ${recorded.response.body.error}\n`);
  assert.equal(result.stdout, '');
});

test('--statement-guid goes to the service as statementGUID, and the code is texted', async () => {
  const { recorded, result, sent, requests } = await replay('verify-request-code-only-statement');

  const typed = recorded.argv[recorded.argv.indexOf('--statement-guid') + 1];
  assert.match(typed, GUID);
  assert.equal(requests, 1);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/v1/verified-destinations');
  assert.deepEqual(sent.body, {
    tenantId: 'cli-dev-agreement', phone: '+14785550125', verifyBy: 'codeOnly', statementGUID: typed,
  });
  const body = recorded.response.body;
  assert.equal(body.status, 'code-sent');
  assert.equal(body.statementCurrent, true);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, `code sent; expires ${body.expiresAt}\n`);
});

test('the value of --statement-guid goes to the service as typed; the tool checks nothing', async () => {
  const { recorded, result, sent } = await replay('verify-request-statement-guid-unknown');

  const typed = recorded.argv[recorded.argv.indexOf('--statement-guid') + 1];
  assert.doesNotMatch(typed, GUID);
  assert.equal(sent.body.statementGUID, typed);
  assert.equal(recorded.response.body.code, 'unknown_statement');
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: unknown_statement: ${recorded.response.body.error}\n`);
  assert.equal(result.stdout, '');

  // Spaces, capitals, and an empty text are not the tool's to judge either (made-up responses).
  for (const value of [' 5B1F0C6E9D2A4C7F8E3A6B9D0C1E2F34 ', '', 'x'.repeat(65)]) {
    const { sent: asked } = await madeUp(
      { status: 400, body: { error: 'A made-up refusal.', code: 'unknown_statement' } },
      ['verify', 'request', '--phone', '+14785550125', '--verify-by', 'codeOnly', '--statement-guid', value],
    );
    assert.equal(asked.body.statementGUID, value);
  }
});

test('an agreement text that was replaced: the code is texted, and a second line says what to do', async () => {
  const { recorded, result, sent } = await replay('verify-request-code-only-statement-replaced');

  assert.equal(sent.body.verifyBy, 'codeOnly');
  assert.match(sent.body.statementGUID, GUID);
  assert.notEqual(sent.body.statementGUID, fixture('verify-request-code-only-statement').request.body.statementGUID);
  const body = recorded.response.body;
  assert.equal(body.status, 'code-sent');
  assert.equal(body.statementCurrent, false);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, `code sent; expires ${body.expiresAt}\n${NOT_CURRENT}\n`);

  const withJson = await replay('verify-request-code-only-statement-replaced', { json: true });
  assert.deepEqual(JSON.parse(withJson.result.stdout), body);
  assert.ok(!withJson.result.stdout.includes('not the current one'));
});

test('already verified: one line, and the second line where the agreement text is not the current one (made-up responses)', async () => {
  const ask = ['verify', 'request', '--phone', '+14785550125', '--verify-by', 'codeOnly', '--statement-guid', 'ab'.repeat(16)];
  const alreadyVerified = (statementCurrent) => ({
    status: 200,
    body: { tenantId: 'cli-dev-agreement', status: 'already-verified', expiresAt: null, statementCurrent },
  });
  assert.equal((await madeUp(alreadyVerified(true), ask)).result.stdout, 'already verified\n');
  assert.equal((await madeUp(alreadyVerified(false), ask)).result.stdout, `already verified\n${NOT_CURRENT}\n`);
});

test('the second line is printed for statementCurrent false alone', async () => {
  // A response without the value, as every request without --statement-guid gets it.
  const { recorded, result } = await replay('verify-request');
  assert.equal('statementCurrent' in recorded.response.body, false);
  assert.equal(result.stdout, `code sent; expires ${recorded.response.body.expiresAt}\n`);

  // Values that are not the word false (made-up responses).
  for (const statementCurrent of [null, 0, '', 'false']) {
    const { result: other } = await madeUp(
      { status: 200, body: { tenantId: 'cli-dev-agreement', status: 'code-sent', expiresAt: '2027-01-01T00:10:00+00:00', statementCurrent } },
      ['verify', 'request', '--phone', '+14785550125', '--verify-by', 'codeOnly', '--statement-guid', 'ab'.repeat(16)],
    );
    assert.equal(other.stdout, 'code sent; expires 2027-01-01T00:10:00+00:00\n', JSON.stringify(statementCurrent));
  }

  // The second line belongs to a code that was texted and to a phone that is verified already. A link to
  // the opt-in page keeps its three lines whatever the value says (a made-up response: the service sends
  // the value with no link).
  const link = 'https://example.com/opt-in.html?t=made-up-token';
  const { result: withALink } = await madeUp(
    { status: 200, body: { tenantId: 'cli-dev-agreement', status: 'opt-in-link-sent', link, expiresAt: '2027-01-03T00:00:00+00:00', statementCurrent: false } },
    ['verify', 'request', '--phone', '+14785550125', '--verify-by', 'optInPage'],
  );
  assert.equal(withALink.code, 0, withALink.stderr);
  assert.equal(
    withALink.stdout,
    'no code texted yet; the link is good until 2027-01-03T00:00:00+00:00\n' +
      `${link}\n` +
      'give the link to the holder of the phone; the page texts the code after they agree\n',
  );
});

for (const [name, destination] of [
  ['verify-request-statement-guid-alone', 'phone'],
  ['verify-request-statement-guid-email', 'email'],
]) {
  test(`${name}: --statement-guid without --verify-by codeOnly is sent as typed, and the service refuses it`, async () => {
    const { recorded, result, sent } = await replay(name);

    assert.equal(typeof sent.body[destination], 'string');
    assert.equal(destination === 'phone' ? 'email' in sent.body : 'phone' in sent.body, false);
    assert.equal('verifyBy' in sent.body, false);
    assert.match(sent.body.statementGUID, GUID);
    assert.equal(recorded.response.body.code, 'invalid_request');
    assert.equal(recorded.response.body.error, 'statementGUID is taken with verifyBy codeOnly alone.');
    assert.equal(result.code, 3);
    assert.equal(result.stderr, `pombity: invalid_request: ${recorded.response.body.error}\n`);
    assert.equal(result.stdout, '');
  });
}

test('--verify-by codeOnly on a sending number that does not ask: the service\'s refusal, exit code 3', async () => {
  const { recorded, result, sent } = await replay('verify-request-code-only-not-asked');

  assert.equal(sent.body.tenantId, 'cli-dev');
  assert.equal(sent.body.verifyBy, 'codeOnly');
  assert.match(sent.body.statementGUID, GUID);
  assert.equal(recorded.response.status, 400);
  assert.equal(recorded.response.body.code, 'invalid_request');
  assert.match(
    recorded.response.body.error,
    /^verifyBy codeOnly cannot be used on this account's sending number \(\+1\d{10}\): that number does not ask for the agreement\. Leave verifyBy and statementGUID out\.$/,
  );
  assert.equal(result.code, 3);
  assert.equal(result.stderr, `pombity: invalid_request: ${recorded.response.body.error}\n`);
  assert.equal(result.stdout, '');
});

test('--statement-guid is a usage error on verify confirm, verify list, and verify remove', async () => {
  for (const argv of [
    ['verify', 'confirm', '--phone', '+14785550125', '--code', '123456', '--statement-guid', 'ab'.repeat(16)],
    ['verify', 'list', '--statement-guid', 'ab'.repeat(16)],
    ['verify', 'remove', '--phone', '+14785550125', '--statement-guid', 'ab'.repeat(16)],
  ]) {
    const { result, requests } = await madeUp({ status: 200, body: {} }, argv);
    assert.equal(result.code, 2, argv.join(' '));
    assert.equal(requests, 0, argv.join(' '));
  }
});

// --- the help and the version ---

test('the help line of verify names the new command and the new option, under every command of verify', async () => {
  for (const sub of ['statement', 'request', 'confirm', 'list', 'remove']) {
    const result = await runCli(['verify', sub, '--help'], {});
    assert.equal(result.code, 0, sub);
    assert.equal(result.stdout, HELP + '\n', sub);
  }
  const all = await runCli(['--help'], {});
  assert.equal(all.code, 0);
  assert.ok(all.stdout.split('\n').includes(`  verify   ${HELP}`), all.stdout);
});

test('verify without a command names the five, the new one first', async () => {
  const result = await runCli(['verify'], { POMBITY_API_URL: 'http://127.0.0.1:9', POMBITY_API_KEY: TEST_KEY, POMBITY_TENANT_ID: 'cli-dev' });
  assert.equal(result.code, 2);
  assert.ok(result.stderr.includes('statement | request | confirm | list | remove'), result.stderr);
});

test('the version is 0.4.0', async () => {
  const result = await runCli(['--version'], {});
  assert.equal(result.code, 0);
  assert.equal(result.stdout, '0.4.0\n');
  assert.equal(JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version, '0.4.0');
});
