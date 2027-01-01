// Records the HTTP fixtures in tests/fixtures/ against a REAL local messaging
// host (messaging-service, Development config: in-memory stores, fake
// providers). Each fixture holds the exact request the CLI must emit and the
// response the live host actually returned. Show-once key secrets are
// redacted at the moment of recording; API keys are never written.
//
// Usage:
//   RECORD_URL=http://127.0.0.1:5179 \
//   RECORD_ADMIN_KEY=... RECORD_SANDBOX_KEY=... \
//   node scripts/record-fixtures.js
//
// The host must be seeded with: a tenant (RECORD_TENANT, default cli-dev) on
// a UTC timezone with a sending number, a sandbox key scoped to it, and an
// opted-in consent for RECORD_PHONE (default +14785550123). The two
// awaiting-approval fixtures need a host that knows a number's status
// (messaging-service from P6-29); they set and restore it themselves. The email
// verification fixtures (P6-23) also need a verified sending domain the tenant
// can use: start the host with Email__SharedDomain set and
// Email__FakeDomainAutoVerify=true, then register and verify that domain
// (PUT /v1/domains/<name>, POST /v1/domains/<name>/verify) with the admin key.
//
// The fixtures of a phone that is confirmed on the opt-in page need a second
// tenant (RECORD_AGREEMENT_TENANT, default cli-dev-agreement) on a sending
// number that asks for the agreement. Most are recorded
// with the admin key, one with the sandbox key, and the send with a live
// key that is minted for it. The token of each recorded link is replaced
// by a made-up one at the moment of recording, in every answer, and an
// answer in which anything else is left is not written (link-tokens.js).
//
// The fixtures of a person who agrees on the account's own page (the
// agreement text of the sending number, which comes with a GUID, and
// requests with --verify-by codeOnly and --statement-guid) are recorded
// under that second tenant, but for two that record the refusals of a
// sending number that does not ask, which go to the first tenant. The
// agreement text is the one that the host's sending number has: give that
// number a sample text that says of itself that it is a sample (the
// operator's call PUT /v1/numbers/<number>, with optIn.statement and
// optIn.statementVersion together), never the agreement text of a real
// sending number. Before it writes a fixture that holds the agreement text
// or names its GUID, the script asks the host for the agreement text, and
// it stops where the host shows none. The fixture of a request that names a
// replaced agreement text is recorded only where
// RECORD_REPLACED_STATEMENT_GUID holds the GUID of an agreement text that
// this sending number had before its present one; without the variable
// that one fixture is left as it is, and the script says so.
//
// The fixture of a code typed after an opt-out is recorded only where
// RECORD_OPTED_OUT_PHONE names a made-up phone for which, under the agreement
// tenant, a code waits and an opt-out by text came after it; without the
// variable that one fixture is left as it is, and the script says so.
//
// RECORD_ONLY=<regex> re-records only the fixtures whose name matches and
// leaves every other fixture file untouched (their recorded answers are read
// back from disk where a later step needs them).
//
// RECORD_FIXTURES_DIR=<folder> reads and writes the fixtures in that folder
// in place of tests/fixtures/. The tests give the script a scratch folder
// with a copy of every fixture, so that a test writes no recorded file
// while the script takes that folder.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaceLinkTokens } from './link-tokens.js';
import { isMadeUpPhone } from './made-up-phone.js';

const url = process.env.RECORD_URL ?? 'http://127.0.0.1:5179';
const adminKey = process.env.RECORD_ADMIN_KEY;
const sandboxKey = process.env.RECORD_SANDBOX_KEY;
const tenant = process.env.RECORD_TENANT ?? 'cli-dev';
const phone = process.env.RECORD_PHONE ?? '+14785550123';
const verifyPhone = process.env.RECORD_VERIFY_PHONE ?? '+14785550124';
const verifyEmail = process.env.RECORD_VERIFY_EMAIL ?? 'dana@example.com';
const agreementTenant = process.env.RECORD_AGREEMENT_TENANT ?? 'cli-dev-agreement';
const agreementPhone = process.env.RECORD_AGREEMENT_PHONE ?? '+14785550125';
const only = process.env.RECORD_ONLY ? new RegExp(process.env.RECORD_ONLY) : null;
const selected = (name) => !only || only.test(name);
const optedOutPhone = process.env.RECORD_OPTED_OUT_PHONE;
const replacedStatementGuid = process.env.RECORD_REPLACED_STATEMENT_GUID;
// Before the first call: every phone that would be written into a fixture
// is a made-up one, or nothing is recorded at all.
for (const [name, value] of [
  ['RECORD_PHONE', phone],
  ['RECORD_VERIFY_PHONE', verifyPhone],
  ['RECORD_AGREEMENT_PHONE', agreementPhone],
  ['RECORD_OPTED_OUT_PHONE', optedOutPhone],
]) {
  if (value !== undefined && !isMadeUpPhone(value)) {
    console.error(`${name} is not a made-up phone (+1, an area code, 555, 01xx): nothing is recorded.`);
    process.exit(2);
  }
}
if (!adminKey || !sandboxKey) {
  console.error('RECORD_ADMIN_KEY and RECORD_SANDBOX_KEY are required.');
  process.exit(2);
}

// An answer that is refused ends the script with exit code 2 and its one
// sentence, after every `finally` on the way has run.
class NotWritten extends Error {}
process.on('uncaughtException', (error) => {
  if (error instanceof NotWritten) {
    console.error(error.message);
    process.exit(2);
  }
  console.error(error);
  process.exit(1);
});

const fixturesDir =
  process.env.RECORD_FIXTURES_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
const recordedAt = new Date().toISOString();

async function call(key, method, path, { body, headers } = {}) {
  const response = await fetch(url + path, {
    method,
    headers: {
      'x-api-key': key,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text.length > 0 ? JSON.parse(text) : null };
}

/** Record one exchange: send the request the CLI will emit, keep the live answer.
 *  `key` overrides the sandbox key for one exchange; no key is ever written. */
async function record(name, argv, { method, path, body, headers }, { redact, key, tenant: forTenant } = {}) {
  if (!selected(name)) {
    return JSON.parse(readFileSync(join(fixturesDir, `${name}.json`), 'utf8')).response;
  }
  const response = await call(key ?? sandboxKey, method, path, { body, headers });
  if (redact) redact(response);
  // Every answer, whatever was asked: the token of a link is replaced, and
  // an answer in which anything else is left is not written.
  response.body = replaceLinkTokens(response.body);
  const fixture = {
    recordedAt,
    recordedAgainst: 'messaging-service local dev host (InMemory stores, Fake/Sandbox providers)',
    argv,
    tenant: forTenant ?? tenant,
    request: { method, path, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) },
    response,
    exitCode: response.status < 400 ? 0 : response.body?.code ? 3 : 1,
  };
  const text = JSON.stringify(fixture, null, 2) + '\n';
  // A number that the host gave, such as the account's sending number, is
  // held to the same rule as a phone that the script is given: written
  // with a plus, or with %2B in a path.
  for (const found of text.match(/(\+|%2B)\d{8,15}/gi) ?? []) {
    if (!isMadeUpPhone(found.replace(/^%2B/i, '+'))) {
      // Thrown, not an exit: a step that changed something at the host puts
      // it back in its `finally` before the script ends.
      throw new NotWritten(`${name}: the answer holds a number that is not made up (+1, an area code, 555, 01xx): it is not written.`);
    }
  }
  writeFileSync(join(fixturesDir, `${name}.json`), text);
  console.log(`${name}: ${response.status}`);
  return response;
}

const q = (pairs) => '?' + new URLSearchParams(pairs).toString();

// --- keys ---
const created = await record(
  'keys-create',
  ['keys', 'create', '--name', 'fixture-key', '--mode', 'sandbox'],
  { method: 'POST', path: '/v1/keys', body: { tenantId: tenant, name: 'fixture-key', mode: 'sandbox' } },
  {
    redact: (response) => {
      if (response.body?.key) response.body.key = 'ak_test_[redacted-at-recording]';
    },
  },
);

await record('keys-list', ['keys', 'list'], {
  method: 'GET',
  path: '/v1/keys' + q({ tenantId: tenant }),
});

await record('keys-revoke', ['keys', 'revoke', '--id', created.body.id], {
  method: 'DELETE',
  path: `/v1/keys/${created.body.id}` + q({ tenantId: tenant }),
});

// --- send / report ---
const sent = await record('send', ['send', '--to', phone, '--body', 'hi', '--idempotency-key', 'fixture-send-1'], {
  method: 'POST',
  path: '/v1/messages',
  headers: { 'idempotency-key': 'fixture-send-1' },
  body: { tenantId: tenant, to: [phone], body: 'hi' },
});

const messageId = sent.body.messages[0].id;
const correlationId = sent.body.correlationId;

await record('report-id', ['report', '--id', messageId], {
  method: 'GET',
  path: `/v1/messages/${messageId}` + q({ tenantId: tenant }),
});

await record('report-list', ['report', '--correlation', correlationId], {
  method: 'GET',
  path: '/v1/messages' + q({ tenantId: tenant, correlationId }),
});

// --- email / preview / consent / usage ---
await record('email', ['email', '--to', 'dev@example.com', '--subject', 'Hello', '--body', 'hi'], {
  method: 'POST',
  path: '/v1/emails',
  body: { tenantId: tenant, to: ['dev@example.com'], subject: 'Hello', body: 'hi' },
});

await record('preview', ['preview', '--to', phone, '--body', 'hi'], {
  method: 'POST',
  path: '/v1/messages/preview',
  body: { tenantId: tenant, to: [phone], body: 'hi' },
});

await record('consent', ['consent', '--phone', phone], {
  method: 'GET',
  path: '/v1/consents' + q({ tenantId: tenant, phone }),
});

await record('usage', ['usage'], {
  method: 'GET',
  path: '/v1/usage' + q({ tenantId: tenant }),
});

// --- verified destinations ---
await record('verify-request', ['verify', 'request', '--phone', verifyPhone], {
  method: 'POST',
  path: '/v1/verified-destinations',
  body: { tenantId: tenant, phone: verifyPhone },
});

// The real code never leaves the provider (by design: it is texted to the
// phone and appears in no log, audit row, or API response), so the recorded
// confirm is the wrong-code refusal — the CLI's named-error path.
await record('verify-confirm', ['verify', 'confirm', '--phone', verifyPhone, '--code', '000000'], {
  method: 'POST',
  path: '/v1/verified-destinations/confirm',
  body: { tenantId: tenant, phone: verifyPhone, code: '000000' },
});

await record('verify-list', ['verify', 'list'], {
  method: 'GET',
  path: '/v1/verified-destinations' + q({ tenantId: tenant }),
});

// Nothing is verified on the recording host, so remove records the honest
// indistinguishable 404 — the CLI's not_found path.
await record('verify-remove', ['verify', 'remove', '--phone', verifyPhone], {
  method: 'DELETE',
  path: `/v1/verified-destinations/${encodeURIComponent(verifyPhone)}` + q({ tenantId: tenant }),
});

// --- verified destinations, the email form (P6-23) ---
// The code is emailed through the live provider even for a sandbox key.
await record('verify-request-email', ['verify', 'request', '--email', verifyEmail], {
  method: 'POST',
  path: '/v1/verified-destinations',
  body: { tenantId: tenant, email: verifyEmail },
});

// As with the phone: the real code never leaves the provider, so the recorded
// confirm is the wrong-code refusal.
await record('verify-confirm-email', ['verify', 'confirm', '--email', verifyEmail, '--code', '000000'], {
  method: 'POST',
  path: '/v1/verified-destinations/confirm',
  body: { tenantId: tenant, email: verifyEmail, code: '000000' },
});

await record('verify-remove-email', ['verify', 'remove', '--email', verifyEmail], {
  method: 'DELETE',
  path: `/v1/verified-destinations/${encodeURIComponent(verifyEmail)}` + q({ tenantId: tenant }),
});

// --- quota refusal, produced for real: cap the sandbox allowance at 0 ---
if (selected('send-quota-exceeded')) {
  const capped = await call(adminKey, 'PUT', `/v1/tenants/${tenant}`, { body: { sandboxSmsMonthlyCap: 0 } });
  if (capped.status !== 200) {
    console.error(`could not cap tenant for the quota fixture: ${capped.status}`);
    process.exit(1);
  }
  await record('send-quota-exceeded', ['send', '--to', phone, '--body', 'over the cap'], {
    method: 'POST',
    path: '/v1/messages',
    body: { tenantId: tenant, to: [phone], body: 'over the cap' },
  });
  await call(adminKey, 'PUT', `/v1/tenants/${tenant}`, { body: { sandboxSmsMonthlyCap: -1 } });
}

// --- a sending number awaiting carrier approval, produced for real ---
// The tenant's number is marked awaiting-carrier-approval with the admin key,
// the two refusals are recorded, and the number is put back to active. A
// verification code is a live text even for a sandbox key, so the sandbox key
// records that refusal; a live send needs a live key, minted for the one
// request and revoked straight after (it is never written anywhere).
const awaitingNames = ['verify-request-number-awaiting-approval', 'send-number-awaiting-approval'];
if (awaitingNames.some(selected)) {
  const current = await call(adminKey, 'GET', `/v1/tenants/${tenant}`);
  const number = current.body?.sendingNumber;
  if (!number) {
    console.error(`tenant ${tenant} has no sending number; cannot record the awaiting-approval fixtures`);
    process.exit(1);
  }
  // Before the number's status is changed: its refusals name the number.
  if (!isMadeUpPhone(number)) {
    console.error(`the sending number of ${tenant} is not a made-up number (+1, an area code, 555, 01xx): nothing is changed at the host and nothing is recorded.`);
    process.exit(2);
  }
  const setStatus = (status) =>
    call(adminKey, 'PUT', `/v1/numbers/${encodeURIComponent(number)}`, { body: { status } });
  if ((await setStatus('awaiting-carrier-approval')).status !== 200) {
    console.error('could not mark the sending number as awaiting carrier approval');
    process.exit(1);
  }
  try {
    await record(
      'verify-request-number-awaiting-approval',
      ['verify', 'request', '--phone', verifyPhone],
      { method: 'POST', path: '/v1/verified-destinations', body: { tenantId: tenant, phone: verifyPhone } },
    );
    if (selected('send-number-awaiting-approval')) {
      const live = await call(adminKey, 'POST', '/v1/keys', {
        body: { tenantId: tenant, name: 'fixture-live-key', mode: 'live' },
      });
      if (live.status !== 200) {
        console.error(`could not mint a live key for the awaiting-approval fixture: ${live.status}`);
        process.exit(1);
      }
      try {
        await record(
          'send-number-awaiting-approval',
          ['send', '--to', phone, '--body', 'hi'],
          { method: 'POST', path: '/v1/messages', body: { tenantId: tenant, to: [phone], body: 'hi' } },
          { key: live.body.key },
        );
      } finally {
        await call(adminKey, 'DELETE', `/v1/keys/${live.body.id}` + q({ tenantId: tenant }));
      }
    }
  } finally {
    await setStatus('active');
  }
}

// --- a phone is confirmed on the opt-in page ---
const onThePage = { key: adminKey, tenant: agreementTenant };
const askFor = (body) => ({
  method: 'POST',
  path: '/v1/verified-destinations',
  body: { tenantId: agreementTenant, ...body },
});

await record(
  'verify-request-opt-in-page',
  ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'optInPage'],
  askFor({ phone: agreementPhone, verifyBy: 'optInPage' }),
  onThePage,
);

await record(
  'verify-request-agreement-required',
  ['verify', 'request', '--phone', agreementPhone],
  askFor({ phone: agreementPhone }),
  onThePage,
);

// --verify-by codeOnly without --statement-guid: the service names the
// missing field.
await record(
  'verify-request-code-only',
  ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'codeOnly'],
  askFor({ phone: agreementPhone, verifyBy: 'codeOnly' }),
  onThePage,
);

await record(
  'verify-request-verify-by-unknown',
  ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'page'],
  askFor({ phone: agreementPhone, verifyBy: 'page' }),
  onThePage,
);

await record(
  'verify-request-verify-by-email',
  ['verify', 'request', '--email', verifyEmail, '--verify-by', 'optInPage'],
  askFor({ email: verifyEmail, verifyBy: 'optInPage' }),
  onThePage,
);

// The first tenant's sending number does not ask for the agreement.
await record(
  'verify-request-opt-in-page-not-asked',
  ['verify', 'request', '--phone', verifyPhone, '--verify-by', 'optInPage'],
  {
    method: 'POST',
    path: '/v1/verified-destinations',
    body: { tenantId: tenant, phone: verifyPhone, verifyBy: 'optInPage' },
  },
);

// --- a person agrees on the account's own page ---
// The fixtures that hold the agreement text or name its GUID. The host is
// asked for the agreement text before one of them is written: where its
// sending number shows none, none of them is recorded. The requests
// name the GUID that the host gives now: a fixture of the agreement text
// that is left as it is holds the one of an earlier host.
const statementPath = '/v1/opt-in-statement' + q({ tenantId: agreementTenant });
const withTheGuid = [
  'verify-request-code-only-statement',
  'verify-request-statement-guid-alone',
  'verify-request-statement-guid-email',
  'verify-request-code-only-not-asked',
];
const ofTheOwnPage = ['verify-statement', ...withTheGuid, 'verify-request-statement-guid-unknown'];
if (replacedStatementGuid) ofTheOwnPage.push('verify-request-code-only-statement-replaced');
let statementGuid;
if (ofTheOwnPage.some(selected)) {
  statementGuid = (await call(adminKey, 'GET', statementPath)).body?.statementGUID;
  if (typeof statementGuid !== 'string') {
    console.error(`the sending number of ${agreementTenant} shows no agreement text; cannot record the fixtures of the account's own page`);
    process.exit(1);
  }
}

// The agreement text of the second tenant's sending number, and the same
// call under the first tenant, whose sending number does not ask.
await record('verify-statement', ['verify', 'statement'], { method: 'GET', path: statementPath }, onThePage);

await record('verify-statement-not-asked', ['verify', 'statement'], {
  method: 'GET',
  path: '/v1/opt-in-statement' + q({ tenantId: tenant }),
});

// The person agreed on the account's own page: the agreement record is
// written and the code is texted.
await record(
  'verify-request-code-only-statement',
  ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'codeOnly', '--statement-guid', statementGuid],
  askFor({ phone: agreementPhone, verifyBy: 'codeOnly', statementGUID: statementGuid }),
  onThePage,
);

// A value that names no agreement text goes to the service as typed.
await record(
  'verify-request-statement-guid-unknown',
  ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'codeOnly', '--statement-guid', 'no-such-agreement-text'],
  askFor({ phone: agreementPhone, verifyBy: 'codeOnly', statementGUID: 'no-such-agreement-text' }),
  onThePage,
);

// --statement-guid without --verify-by codeOnly, and with an email address.
await record(
  'verify-request-statement-guid-alone',
  ['verify', 'request', '--phone', agreementPhone, '--statement-guid', statementGuid],
  askFor({ phone: agreementPhone, statementGUID: statementGuid }),
  onThePage,
);

await record(
  'verify-request-statement-guid-email',
  ['verify', 'request', '--email', verifyEmail, '--statement-guid', statementGuid],
  askFor({ email: verifyEmail, statementGUID: statementGuid }),
  onThePage,
);

// The first tenant's sending number does not ask for the agreement.
await record(
  'verify-request-code-only-not-asked',
  ['verify', 'request', '--phone', verifyPhone, '--verify-by', 'codeOnly', '--statement-guid', statementGuid],
  {
    method: 'POST',
    path: '/v1/verified-destinations',
    body: { tenantId: tenant, phone: verifyPhone, verifyBy: 'codeOnly', statementGUID: statementGuid },
  },
);

// A request that names an agreement text that was replaced. It is recorded
// only against a host whose sending number of the agreement tenant had the
// agreement text of RECORD_REPLACED_STATEMENT_GUID before its present one.
if (!replacedStatementGuid && selected('verify-request-code-only-statement-replaced')) {
  console.log('verify-request-code-only-statement-replaced: left as it is (RECORD_REPLACED_STATEMENT_GUID is not set)');
} else if (replacedStatementGuid && selected('verify-request-code-only-statement-replaced')) {
  await record(
    'verify-request-code-only-statement-replaced',
    ['verify', 'request', '--phone', agreementPhone, '--verify-by', 'codeOnly', '--statement-guid', replacedStatementGuid],
    askFor({ phone: agreementPhone, verifyBy: 'codeOnly', statementGUID: replacedStatementGuid }),
    onThePage,
  );
}

// A code typed after a STOP. It is recorded only against a host on which
// the holder of RECORD_OPTED_OUT_PHONE agreed under the agreement tenant,
// on the opt-in page or on the account's own page, was texted a code, and
// then opted out. No real code is needed: the service refuses before it
// looks at the code.
if (!optedOutPhone && selected('verify-confirm-opted-out')) {
  console.log('verify-confirm-opted-out: left as it is (RECORD_OPTED_OUT_PHONE is not set)');
} else if (optedOutPhone && selected('verify-confirm-opted-out')) {
  await record(
    'verify-confirm-opted-out',
    ['verify', 'confirm', '--phone', optedOutPhone, '--code', '000000'],
    {
      method: 'POST',
      path: '/v1/verified-destinations/confirm',
      body: { tenantId: agreementTenant, phone: optedOutPhone, code: '000000' },
    },
    onThePage,
  );
}

// A live send to a phone that is not confirmed for the account: its holder
// has not agreed, or, in a run that recorded the fixtures of the account's
// own page above, has agreed and not typed the code. A live send needs a
// live key, minted for the one request. It is revoked straight after, and
// the recording says so loudly if the revoke was refused.
if (selected('send-agreement-required')) {
  const live = await call(adminKey, 'POST', '/v1/keys', {
    body: { tenantId: agreementTenant, name: 'fixture-live-key', mode: 'live' },
  });
  if (live.status !== 200) {
    console.error(`could not mint a live key for the agreement fixture: ${live.status}`);
    process.exit(1);
  }
  try {
    await record(
      'send-agreement-required',
      ['send', '--to', agreementPhone, '--body', 'hi'],
      {
        method: 'POST',
        path: '/v1/messages',
        body: { tenantId: agreementTenant, to: [agreementPhone], body: 'hi' },
      },
      { key: live.body.key, tenant: agreementTenant },
    );
  } finally {
    const revoked = await call(adminKey, 'DELETE', `/v1/keys/${live.body.id}` + q({ tenantId: agreementTenant }));
    if (revoked.status >= 300) {
      console.error(`the live key of the agreement fixture was NOT revoked: ${revoked.status}`);
      process.exitCode = 1;
    }
  }
}

console.log('done');
