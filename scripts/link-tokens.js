// The token of a link to the opt-in page opens the page for one phone, so
// none is kept in a recorded answer: at the moment of recording it is
// replaced by a made-up one of the same form. The recording script applies
// this to every answer it writes, and the tests apply the same check to
// every recorded answer and every snapshot.

export const MADE_UP_TOKEN = '0123456789abcdef'.repeat(4);

/** Throws when `text` holds anything that could be a token and is not the
 *  made-up one: something other than "#" and the made-up token behind the
 *  address of the opt-in page, or another long token behind a "#" anywhere. */
export function assertNoRealToken(text) {
  const left = () => {
    throw new Error('a recorded answer holds a link whose token was not replaced; nothing was written for it');
  };
  for (const [, rest] of text.matchAll(/opt-in\.html([^"\s\\]*)/g)) {
    if (rest !== '' && rest !== '#' + MADE_UP_TOKEN) left();
  }
  for (const [, token] of text.matchAll(/#([0-9A-Za-z_-]{32,})/g)) {
    if (token !== MADE_UP_TOKEN) left();
  }
}

/** The answer's body with the token of every link replaced by the made-up
 *  one. Throws, before anything is written, when something else is left. */
export function replaceLinkTokens(body) {
  const text = JSON.stringify(body ?? null).replace(
    /#[0-9a-f]{64}(?![0-9A-Za-z_-])/g,
    '#' + MADE_UP_TOKEN,
  );
  assertNoRealToken(text);
  return JSON.parse(text);
}
