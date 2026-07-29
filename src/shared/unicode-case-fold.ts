const DOTLESS_LATIN_SMALL_I = 0x0131;
const LATIN_CAPITAL_SHARP_S = 0x1e9e;

const CHEROKEE_CAPITAL_START = 0x13a0;
const CHEROKEE_CAPITAL_END = 0x13f5;
const CHEROKEE_SMALL_SUPPLEMENT_START = 0x13f8;
const CHEROKEE_SMALL_SUPPLEMENT_END = 0x13fd;
const CHEROKEE_SMALL_START = 0xab70;
const CHEROKEE_SMALL_END = 0xabbf;

/**
 * Produces a normalized Unicode Default Case Folding identity without using a
 * locale. ECMAScript's scalar upper/lower round trip implements the regular
 * full folds (including expansions and sigma); Default Case Folding's three
 * exceptional families are made explicit below: dotless i stays distinct,
 * capital sharp s expands to `ss`, and Cherokee folds to uppercase.
 */
export function unicodeCaseFold(value: string): string {
  let identity = "";
  for (const scalar of value.normalize("NFC")) {
    identity += foldScalar(scalar);
  }
  return identity.normalize("NFC");
}

function foldScalar(scalar: string): string {
  const codePoint = scalar.codePointAt(0)!;
  if (codePoint === DOTLESS_LATIN_SMALL_I) {
    return scalar;
  }
  if (codePoint === LATIN_CAPITAL_SHARP_S) {
    return "ss";
  }
  if (
    codePoint >= CHEROKEE_CAPITAL_START &&
    codePoint <= CHEROKEE_CAPITAL_END
  ) {
    return scalar;
  }
  if (
    codePoint >= CHEROKEE_SMALL_SUPPLEMENT_START &&
    codePoint <= CHEROKEE_SMALL_SUPPLEMENT_END
  ) {
    return String.fromCodePoint(codePoint - 0x8);
  }
  if (
    codePoint >= CHEROKEE_SMALL_START &&
    codePoint <= CHEROKEE_SMALL_END
  ) {
    return String.fromCodePoint(codePoint - 0x97d0);
  }
  return scalar.toUpperCase().toLowerCase();
}
