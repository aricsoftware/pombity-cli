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
