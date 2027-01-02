# pombity

Command-line client for **Pombity** — texting for your application, with the compliance built in.

## For agents

**What this is.** `pombity` is a thin command-line wrapper over the Pombity messaging HTTP API. It sends SMS and email, previews sends, checks consent, reads delivery reports and usage, manages API keys, and verifies destinations (phone numbers and email addresses). Every command takes `--json`, which prints the API's response body verbatim on stdout — parse that, not the human text.

**The three commands that matter.**

```bash
pombity send --to +14785550123 --body "hi" --json         # send a text
pombity report --id <messageId> --json                     # did it deliver?
# confirm a phone on the opt-in page:
pombity verify request --phone +14785550123 --verify-by optInPage --json   # answers with a link to the opt-in page
# or take the person's agreement on your own page:
pombity verify statement --json                            # the agreement text for your page, with its GUID
pombity verify request --phone +14785550123 --verify-by codeOnly --statement-guid <GUID> --json   # after the person ticked the box: texts the code
# then confirm with the code (on the opt-in page the holder can type it there instead):
pombity verify confirm --phone +14785550123 --code 123456 --json
```

An email address is verified the same way (from version 0.2.0): `pombity verify request --email you@example.com`, then `pombity verify confirm --email you@example.com --code 123456`. The code arrives by email.

**Take a person's agreement to texts on your own page (exact steps)**

1. Ask for the current agreement text each time, before you show your page: `GET /v1/opt-in-statement?tenantId=<your account>`. The response to the API call holds `statement` (the words), `statementGUID`, `sendingNumber`, `termsUrl`, and `privacyUrl`. Keep none of them from an earlier call. (MCP `get_opt_in_statement`; CLI `pombity verify statement --json`)
2. Show on your page, in this order: the field for the mobile number; the sentence "Texts come from <sendingNumber>."; an empty tick box with the words of `statement` beside it, exactly as they came; and the two links, "Terms and Conditions" to `termsUrl` and "Privacy Policy" to `privacyUrl`. Do not tick the box for the person, and do not change, shorten, or translate the words.
3. When the person has ticked the box and sent the form, send `POST /v1/verified-destinations` with `tenantId`, `phone`, `"verifyBy": "codeOnly"`, and the `statementGUID` that this page showed. The service writes the agreement record and only then texts a 6-digit code. Send this request only for a person who ticked the box. (MCP `request_verified_destination`; CLI `pombity verify request --phone <phone> --verify-by codeOnly --statement-guid <GUID> --json`)
4. Read the response to the API call. `"status": "code-sent"`: go on with step 5. `"status": "already-verified"`: go to step 7. `"statementCurrent": false`: the agreement text is not the current one; do step 1 again before the next person sees your page. Every error body carries a `code`: after `unknown_statement` do step 1 and show the page again; after `destination_opted_out` the person first texts START to `sendingNumber`; after `provider_error` the agreement is on record and no code came: send the request again.
5. Ask the person for the code on your page. It is good for 10 minutes.
6. Send `POST /v1/verified-destinations/confirm` with `tenantId`, `phone`, and `code` as a text in quotes (it can begin with 0). The phone is then confirmed for your account. (MCP `confirm_verified_destination`; CLI `pombity verify confirm --phone <phone> --code <code> --json`)
7. Send your messages with `POST /v1/messages`. A text to a confirmed phone is sent at any hour: you choose the hour. (MCP `send_text`; CLI `pombity send`)

**Confirm a phone on Pombity's opt-in page (exact steps)**

1. Send `POST /v1/verified-destinations` with `tenantId`, `phone`, and `"verifyBy": "optInPage"`. No code is texted. The response to the API call has the `status` `opt-in-link-sent`, a `link`, and `expiresAt`; the link is good for 24 hours and is also emailed once to your account's own email address, where one is on record. `"status": "already-verified"`: go to step 5. (MCP `request_verified_destination`; CLI `pombity verify request --phone <phone> --verify-by optInPage --json`)
2. Give the link to the holder of the phone, and do not open it for them.
3. On the page the holder types the phone's number, ticks the box, and clicks "Text me the code". The service writes the agreement record and only then texts the code.
4. The holder types the code on the page, or gives it to you for `POST /v1/verified-destinations/confirm` with `tenantId`, `phone`, and `code` as a text in quotes. (MCP `confirm_verified_destination`; CLI `pombity verify confirm --phone <phone> --code <code> --json`)
5. Read `GET /v1/verified-destinations?tenantId=<your account>`: the phone is in the list once it is confirmed. Then send your messages with `POST /v1/messages`, at the hour that you choose. (The list: CLI `pombity verify list --json`; no MCP tool reads it.)

**Rules the service enforces — do not re-implement them, and do not try to route around them.**

- **Consent**: the service keeps the consent ledger. A send to a number that opted out (STOP) or never opted in is refused or recorded `Blocked` — that is correct behavior, not an error to retry.
- **STOP / HELP** are handled by the service on every number it sends from. Never send your own opt-out instructions or re-text a number after a STOP.
- **What the service adds to a text**: your account's name in front and "Reply STOP to opt out, HELP for help." behind. On the Free plan "Msg sent via Pombity." stands before that line. Write none of it into `--body`. Segments are counted on the text as it is sent, and `pombity preview` shows that count.
- **Quiet hours**: a text to a phone that is confirmed for your account is sent at any hour: you choose the hour. Any other text is not sent between 8 pm and 8 am in your account's time zone (US Eastern for an account made by sign-up): its status is `Blocked`, with "Within tenant quiet hours.", and it is not sent later. Two exceptions: a single-recipient response within 15 minutes of the recipient's own action, and an emergency text of an account that has the override, which sign-up leaves off.
- **Quotas**: refusals come back as `quota_exceeded` with the cap, honest usage, and the reset moment (`resetsAt`). Do not retry before it; check `pombity usage`.
- **Velocity**: a burst past the per-key limit answers HTTP 429 with `Retry-After`. Back off exactly that long.
- **Verified destinations**: on a free tier, live texts go only to phones that are confirmed for your account, each by its holder's own agreement, and live email only to addresses you have proven you control (`destination_not_verified` otherwise). An account holds at most 10,000 verified destinations in all. Sandbox sends are exempt. A live text goes to a phone only after its holder has agreed, on the opt-in page or on your own page, and typed the code (`destination_not_verified` or `text_agreement_required` otherwise).
- **A number the carrier has not approved yet**: while your account's sending number is awaiting carrier approval, a live text and a phone verification (`pombity verify request --phone …`) are refused with `number_awaiting_carrier_approval`, before anything reaches the carrier and without using your allowance. Live texting starts when the carrier approves the number; do not retry in a loop. Sandbox sends and email work meanwhile, and so does verifying an email address (`--email`). An account with no sending number it may use is refused `no_sending_number`.
- **Email**: an account without its own verified sending domain sends plain text only (`--html` is refused with `html_requires_verified_domain`) from one shared sender, notify@mail.pombity.com, shown as "Pombity". The service puts "Sent by <organization> via Pombity" as the first line of the body, and adds the unsubscribe header and the unsubscribe line to every live email that is not going to your own verified address: never write your own. An address that unsubscribed, hard-bounced, or complained is `Blocked` from then on; that is the rule working, not an error to retry.
- **Sandbox keys** (`ak_test_…`) never create carrier traffic: sends route to a simulator with realistic `Delivered` receipts, and every rule above still runs. Develop against a sandbox key.
- **Idempotency**: pass `--idempotency-key <token>` on `send`/`email`; a retry with the same key returns the original response and sends nothing. Use it for any retry logic. A send that was refused with `text_agreement_required` goes again under a new key once the phone is confirmed: for 24 hours the old key answers with the refusal.

**Exit codes** (branch on these, not on prose):

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | network failure, or a response without a catalog code |
| 2 | usage or configuration error (bad flags, missing key/url/tenant) |
| 3 | the API refused with a named catalog code — the code is on stderr (`pombity: <code>: …`) and, with `--json`, the full error body is on stdout |

Every error body of the API carries a machine-readable `code` from the service's test-locked catalog (`invalid_api_key`, `quota_exceeded`, `destination_not_verified`, `text_agreement_required`, `unknown_statement`, `content_refused`, `account_suspended`, `number_awaiting_carrier_approval`, …).

When the CLI ends with exit code 1, no response came, the response carried no `code`, or the CLI itself failed, and standard error says which, with the HTTP status where there is one: under a status below 500 the request could most often not be read as the call takes it, so correct the command or its settings (the API's address in `POMBITY_API_URL` or `--api-url`, a date, or an id) before you run it again; with no response at all, or under HTTP 500 or above, the fault most often lies outside your request (a connection that failed or timed out, a service that could not be reached or was restarting, or a fault inside the service), so run the same command again later, a message only with the same `--idempotency-key`, and if it then fails in the same way, hold the command against `pombity --help`.

## Install

```bash
npm install -g pombity
```

Requires Node 20+. The package has zero dependencies.

## Configuration

The CLI reads, in order of precedence:

1. Flags: `--tenant`, `--api-url` (there is deliberately no `--api-key` flag — keys on command lines leak into shell history).
2. Environment: `POMBITY_API_KEY`, `POMBITY_API_URL`, `POMBITY_TENANT_ID`.
3. `~/.config/pombity/config.json` (or `$XDG_CONFIG_HOME/pombity/config.json`):
4. Default API URL when none is configured: `https://api.pombity.com`.

```json
{ "apiKey": "ak_live_…", "apiUrl": "https://…", "tenantId": "your-tenant" }
```

A config file in the **working directory is never read** (test-locked): a checked-out repository cannot plant credentials or redirect the CLI.

## Commands

Every command accepts `--json`, `--tenant <id>`, `--api-url <url>`.

| Command | What it does |
|---|---|
| `send --to <phone>… --body <text>` | Send a text. Also `--template`, `--merge k=v`, `--category`, `--correlation`, `--idempotency-key`. |
| `email --to <addr>… --subject <s> --body <text>` | Send an email. Also `--html` (needs your own verified sending domain), `--template`, `--merge`, `--category`, `--correlation`, `--idempotency-key`. |
| `preview --to <phone>… --body <text>` | Segments, recipients, consent-blocked counts — nothing is sent. |
| `consent [--phone <p>] [--history]` | Current consent for a phone, its full history, or the tenant's current list. |
| `report --id <messageId>` | One message with its delivery receipts. |
| `report [--correlation <id>] [--since <iso>] [--until <iso>] [--mode live\|sandbox]` | The message log. |
| `usage` | This month's counts, caps, and account standing. |
| `keys list` / `keys create --name <n> [--mode live\|sandbox]` / `keys revoke --id <id>` | Key lifecycle. A created key is shown **once**. Rotate = create, move over, revoke. |
| `verify statement` / `verify request --phone <p> [--verify-by optInPage\|codeOnly] [--statement-guid <GUID>]` / `verify confirm --phone <p> --code <c>` / `verify list` / `verify remove --phone <p>` | Verified destinations for free-tier live sends. `--verify-by` from 0.4.0. `verify statement` prints the agreement text that your own page shows, with its GUID, and `--statement-guid` sends that GUID with the request: both from 0.4.0. |
| `verify request --email <e>` / `verify confirm --email <e> --code <c>` / `verify remove --email <e>` | The same for an email address (0.2.0). Exactly one of `--phone` or `--email`. |

## Development

```bash
npm test        # recorded-fixture replay tests + --json snapshots (node:test, no deps)
npm run lint    # syntax + ESM + dependency-freedom checks
```

Tests replay HTTP fixtures recorded against a real local messaging host (`scripts/record-fixtures.js`; see its header for the required seeding). `UPDATE_SNAPSHOTS=1 npm test` regenerates the `--json` snapshots deliberately.

## Publishing

`.github/workflows/publish.yml` publishes to npm **only** on a `v*` tag **and** only when the repository variable `NPM_PUBLISH_ENABLED` is `'true'`. While the variable is not set, a tag alone cannot publish. Both locks are test-locked in `tests/workflows.test.js`.
