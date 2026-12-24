// A phone number that belongs to nobody: +1, an area code, the exchange 555,
// and a line number from 0100 to 0199, the range kept for examples. The
// recording script writes a phone into a fixture only where this says yes,
// so that no person's number reaches a file of this repository.
export function isMadeUpPhone(phone) {
  return typeof phone === 'string' && /^\+1[2-9]\d{2}55501\d{2}$/.test(phone);
}
