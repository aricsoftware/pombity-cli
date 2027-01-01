// The words that a person or an agent reads in this package: the README, the
// help, and the package file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, repoRoot } from './helpers.js';
import { commands } from '../src/commands.js';

const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
const packageFile = readFileSync(join(repoRoot, 'package.json'), 'utf8');

// The service's formal name, in any casing and with any white space between
// its words, a line break too. The private sector sees "Pombity" alone.
const FORMAL_NAME = /aric\s+communication\s+service/i;

test('the check for the formal name finds it in any casing and over a line break', () => {
  for (const text of ['Aric Communication Service', 'ARIC COMMUNICATION SERVICE', 'the aric\ncommunication  service', 'Aric\tCommunication\r\nService']) {
    assert.match(text, FORMAL_NAME);
  }
  for (const text of ['Azure Communication Services', 'Aric Software', 'Communication Service']) {
    assert.doesNotMatch(text, FORMAL_NAME);
  }
});

test('the formal name stands in no word of the README, the help, and the package file', async () => {
  assert.doesNotMatch(readme, FORMAL_NAME, 'README.md');
  assert.doesNotMatch(packageFile, FORMAL_NAME, 'package.json');

  const help = await runCli(['--help'], {});
  assert.equal(help.code, 0);
  assert.doesNotMatch(help.stdout, FORMAL_NAME, 'pombity --help');
  for (const [name, command] of Object.entries(commands)) {
    const forms = command.sub ? Object.keys(command.sub).map((sub) => [name, sub, '--help']) : [[name, '--help']];
    for (const argv of forms) {
      const result = await runCli(argv, {});
      assert.equal(result.code, 0, argv.join(' '));
      assert.ok(result.stdout.length > 0, argv.join(' '));
      assert.doesNotMatch(result.stdout, FORMAL_NAME, argv.join(' '));
    }
  }
});

test('the table of commands names verify statement and --statement-guid, both from 0.4.0', () => {
  const rows = readme.split('\n').filter((line) => line.startsWith('| `verify statement`'));
  assert.equal(rows.length, 1, 'one row of the table begins with `verify statement`');
  const [commandCell, whatItDoes] = rows[0].split(' | ').map((cell) => cell.replace(/^\| | \|$/g, ''));
  assert.equal(
    commandCell,
    '`verify statement` / `verify request --phone <p> [--verify-by optInPage\\|codeOnly] [--statement-guid <GUID>]` / `verify confirm --phone <p> --code <c>` / `verify list` / `verify remove --phone <p>`',
  );
  assert.match(whatItDoes, /`verify statement`[^.]*`--statement-guid`[^.]*from 0\.4\.0\./);
  assert.ok(whatItDoes.includes('`--verify-by` from 0.3.0.'));
});

test('the README does not say that --verify-by codeOnly is disabled', () => {
  assert.ok(!readme.includes('disabled temporarily'));
  assert.doesNotMatch(readme, /codeOnly` is refused/);
});

// --- the README's words ---
// The sentences below stand in the README word for word. The two workflows
// are the exact steps by which an agent confirms a phone; beside an API
// call each step names the MCP tool and this tool's command.
const lines = readme.split('\n');
const once = (line) => lines.filter((other) => other === line).length === 1;

const FIRST_HEADING = "**Take a person's agreement to texts on your own page (exact steps)**";
const FIRST_WORKFLOW = [
  "1. Ask for the current agreement text each time, before you show your page: `GET /v1/opt-in-statement?tenantId=<your account>`. The response to the API call holds `statement` (the words), `statementGUID`, `sendingNumber`, `termsUrl`, and `privacyUrl`. Keep none of them from an earlier call. (MCP `get_opt_in_statement`; CLI `pombity verify statement --json`)",
  "2. Show on your page, in this order: the field for the mobile number; the sentence \"Texts come from <sendingNumber>.\"; an empty tick box with the words of `statement` beside it, exactly as they came; and the two links, \"Terms and Conditions\" to `termsUrl` and \"Privacy Policy\" to `privacyUrl`. Do not tick the box for the person, and do not change, shorten, or translate the words.",
  "3. When the person has ticked the box and sent the form, send `POST /v1/verified-destinations` with `tenantId`, `phone`, `\"verifyBy\": \"codeOnly\"`, and the `statementGUID` that this page showed. The service writes the agreement record and only then texts a 6-digit code. Send this request only for a person who ticked the box. (MCP `request_verified_destination`; CLI `pombity verify request --phone <phone> --verify-by codeOnly --statement-guid <GUID> --json`)",
  "4. Read the response to the API call. `\"status\": \"code-sent\"`: go on with step 5. `\"status\": \"already-verified\"`: go to step 7. `\"statementCurrent\": false`: the agreement text is not the current one; do step 1 again before the next person sees your page. Every error body carries a `code`: after `unknown_statement` do step 1 and show the page again; after `destination_opted_out` the person first texts START to `sendingNumber`; after `provider_error` the agreement is on record and no code came: send the request again.",
  "5. Ask the person for the code on your page. It is good for 10 minutes.",
  "6. Send `POST /v1/verified-destinations/confirm` with `tenantId`, `phone`, and `code` as a text in quotes (it can begin with 0). The phone is then confirmed for your account. (MCP `confirm_verified_destination`; CLI `pombity verify confirm --phone <phone> --code <code> --json`)",
  "7. Send your messages with `POST /v1/messages`. A text to a confirmed phone is sent at any hour: you choose the hour. (MCP `send_text`; CLI `pombity send`)",
];
const SECOND_HEADING = "**Confirm a phone on Pombity's opt-in page (exact steps)**";
const SECOND_WORKFLOW = [
  "1. Send `POST /v1/verified-destinations` with `tenantId`, `phone`, and `\"verifyBy\": \"optInPage\"`. No code is texted. The response to the API call has the `status` `opt-in-link-sent`, a `link`, and `expiresAt`; the link is good for 24 hours and is also emailed once to your account's own email address, where one is on record. `\"status\": \"already-verified\"`: go to step 5. (MCP `request_verified_destination`; CLI `pombity verify request --phone <phone> --verify-by optInPage --json`)",
  "2. Give the link to the holder of the phone, and do not open it for them.",
  "3. On the page the holder types the phone's number, ticks the box, and clicks \"Text me the code\". The service writes the agreement record and only then texts the code.",
  "4. The holder types the code on the page, or gives it to you for `POST /v1/verified-destinations/confirm` with `tenantId`, `phone`, and `code` as a text in quotes. (MCP `confirm_verified_destination`; CLI `pombity verify confirm --phone <phone> --code <code> --json`)",
  "5. Read `GET /v1/verified-destinations?tenantId=<your account>`: the phone is in the list once it is confirmed. Then send your messages with `POST /v1/messages`, at the hour that you choose. (The list: CLI `pombity verify list --json`; no MCP tool reads it.)",
];
const QUIET_HOURS = "- **Quiet hours**: a text to a phone that is confirmed for your account is sent at any hour: you choose the hour. Any other text is not sent between 8 pm and 8 am in your account's time zone (US Eastern for an account made by sign-up): its status is `Blocked`, with \"Within tenant quiet hours.\", and it is not sent later. Two exceptions: a single-recipient response within 15 minutes of the recipient's own action, and an emergency text of an account that has the override, which sign-up leaves off.";
const VERIFIED_DESTINATIONS = "- **Verified destinations**: on a free tier, live texts go only to phones that are confirmed for your account, each by its holder's own agreement, and live email only to addresses you have proven you control (`destination_not_verified` otherwise). An account holds at most 10,000 verified destinations in all. Sandbox sends are exempt. A live text goes to a phone only after its holder has agreed, on the opt-in page or on your own page, and typed the code (`text_agreement_required` otherwise).";
const CODE_OF_AN_ERROR = "Every error body of the API carries a machine-readable `code` from the service's test-locked catalog (`invalid_api_key`, `quota_exceeded`, `destination_not_verified`, `text_agreement_required`, `unknown_statement`, `content_refused`, `account_suspended`, `number_awaiting_carrier_approval`, …).";
const WITHOUT_A_CODE = "When the CLI ends with exit code 1, no response came, the response carried no `code`, or the CLI itself failed, and standard error says which, with the HTTP status where there is one: under a status below 500 the request could most often not be read as the call takes it, so correct the command or its settings (the API's address in `POMBITY_API_URL` or `--api-url`, a date, or an id) before you run it again; with no response at all, or under HTTP 500 or above, the fault most often lies outside your request (a connection that failed or timed out, a service that could not be reached or was restarting, or a fault inside the service), so run the same command again later, a message only with the same `--idempotency-key`, and if it then fails in the same way, hold the command against `pombity --help`.";

test('the README holds both workflows step by step, word for word, one behind the other', () => {
  const first = lines.indexOf(FIRST_HEADING);
  assert.notEqual(first, -1, 'the heading of the first workflow');
  assert.deepEqual(lines.slice(first, first + FIRST_WORKFLOW.length + 3), [FIRST_HEADING, '', ...FIRST_WORKFLOW, '']);
  const second = first + FIRST_WORKFLOW.length + 3;
  assert.deepEqual(lines.slice(second, second + SECOND_WORKFLOW.length + 3), [SECOND_HEADING, '', ...SECOND_WORKFLOW, '']);
  assert.ok(once(FIRST_HEADING) && once(SECOND_HEADING), 'each heading stands once');
  // They stand in the part for agents, behind the commands at its head.
  assert.ok(lines.indexOf('## For agents') < first);
  assert.ok(lines.indexOf('**The three commands that matter.**') < first);
  assert.ok(second < lines.indexOf('## Install'));
});

// The commands in the block under "The three commands that matter".
function commandsAtTheHead() {
  const start = lines.indexOf('**The three commands that matter.**');
  const open = lines.indexOf('```bash', start);
  const end = lines.indexOf('```', open + 1);
  assert.ok(start !== -1 && open === start + 2 && end > open, 'the block of commands at the head');
  return lines.slice(open + 1, end).map((line) => line.split('#')[0].trim()).filter((command) => command.length > 0);
}

test('the commands at the head of the README show both ways to confirm a phone', () => {
  assert.deepEqual(commandsAtTheHead(), [
    'pombity send --to +14785550123 --body "hi" --json',
    'pombity report --id <messageId> --json',
    'pombity verify request --phone +14785550123 --verify-by optInPage --json',
    'pombity verify statement --json',
    'pombity verify request --phone +14785550123 --verify-by codeOnly --statement-guid <GUID> --json',
    'pombity verify confirm --phone +14785550123 --code 123456 --json',
  ]);
});

test('every command that the two workflows and the head of the README name is one that the tool takes', async () => {
  const named = commandsAtTheHead();
  for (const step of [...FIRST_WORKFLOW, ...SECOND_WORKFLOW]) {
    for (const found of step.matchAll(/CLI `(pombity [^`]+)`/g)) named.push(found[1]);
  }
  assert.equal(named.length, 6 + 7, 'six commands at the head and seven in the steps');
  for (const command of named) {
    const [program, ...argv] = command.split(/\s+/);
    assert.equal(program, 'pombity');
    // With --help the tool reads the command and its options and sends nothing.
    const result = await runCli([...argv, '--help'], {});
    assert.equal(result.code, 0, `${command}: ${result.stderr}`);
  }
  // The check refuses a command and an option that the tool does not have.
  assert.equal((await runCli(['verify', 'agreement', '--help'], {})).code, 2);
  assert.equal((await runCli(['verify', 'request', '--statement', 'x', '--help'], {})).code, 2);
});

test('the rule on quiet hours: a text to a confirmed phone is sent at any hour', () => {
  assert.ok(once(QUIET_HOURS));
  assert.ok(!readme.includes('held overnight'));
  assert.ok(!readme.includes("key holder's own verified number"));
});

test('the rule on verified destinations: whose phones, how many, and the agreement on either page', () => {
  assert.ok(once(VERIFIED_DESTINATIONS));
  assert.ok(!readme.includes('that the key holder proved'));
  assert.ok(!readme.includes('at most 3 verified destinations'));
  assert.ok(!readme.includes('Confirm only phones that belong to the holder of the account'));
  assert.ok(!readme.includes('the code that the page texts'));
});

test('the sentence on the code of an error, and behind it the sentence on exit code 1', () => {
  const at = lines.indexOf(CODE_OF_AN_ERROR);
  assert.notEqual(at, -1);
  assert.deepEqual(lines.slice(at, at + 4), [CODE_OF_AN_ERROR, '', WITHOUT_A_CODE, '']);
  assert.ok(once(CODE_OF_AN_ERROR) && once(WITHOUT_A_CODE));
  // No place says that every error of the API carries a code, and no place names a code that the service no longer gives.
  assert.ok(!readme.includes('Every API error carries'));
  assert.ok(!readme.includes('not_implemented'));
});
