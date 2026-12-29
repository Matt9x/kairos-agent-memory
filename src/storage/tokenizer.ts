/**
 * FTS5 token projection for exact literal substring candidate retrieval.
 *
 * SQLite's built-in unicode61 tokenizer treats contiguous CJK text as one token
 * and splits code identifiers unpredictably. Instead we project normalized text
 * (NFKC, lower-case, whitespace removed) into alphanumeric-tokenized character
 * bigrams stored contiguously first, followed by unigrams for single-character
 * queries.
 *
 * A query chunk of two or more code points becomes an FTS5 phrase over its
 * consecutive bigrams, which matches exactly when the literal chunk occurs in
 * the indexed text — including English words, camelCase/snake_case code
 * identifiers, paths like `src/auth.ts`, emoji and short CJK words (for example
 * two-character Chinese terms). Single-code-point chunks use unigram tokens.
 * Candidate matches are still re-checked by the live Kairos gate; the FTS table
 * is derived and never authoritative.
 */

const TOKEN_RADIX = 36;
const CODEPOINT_WIDTH = 4; // 36^4 > 0x10FFFF, so every code point fits exactly.

const normalize = (value: string): string =>
  value.normalize('NFKC').toLocaleLowerCase('en-US').trim();

const WHITESPACE = /\s/u;

function codepoints(value: string): number[] {
  const points: number[] = [];
  for (const char of value) {
    if (WHITESPACE.test(char)) continue;
    const cp = char.codePointAt(0);
    if (cp !== undefined) points.push(cp);
  }
  return points;
}

const encodePoint = (cp: number): string => cp.toString(TOKEN_RADIX).padStart(CODEPOINT_WIDTH, '0');
const unigramToken = (cp: number): string => `u${encodePoint(cp)}`;
const bigramToken = (left: number, right: number): string => `b${encodePoint(left)}${encodePoint(right)}`;

/** Build the space-separated token document stored in claims_fts.tokens. */
export function ftsTokensForText(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  const points = codepoints(normalize(text));
  if (!points.length) return '';
  const tokens: string[] = [];
  // Bigrams come first and stay contiguous so phrase queries can match exact
  // consecutive character runs.
  for (let i = 0; i + 1 < points.length; i++) {
    tokens.push(bigramToken(points[i]!, points[i + 1]!));
  }
  for (const cp of points) tokens.push(unigramToken(cp));
  return tokens.join(' ');
}

/**
 * Build an FTS5 MATCH expression for the literal query-chunk semantics used by
 * the memory core: normalize, split on whitespace, and require every chunk to
 * occur literally.
 */
export function ftsQueryExpression(query: string): string | null {
  if (typeof query !== 'string') return null;
  const chunks = normalize(query).split(/\s+/u).filter(Boolean);
  if (!chunks.length) return null;
  const chunkExpressions: string[] = [];
  for (const chunk of chunks) {
    const points = codepoints(chunk);
    if (!points.length) continue;
    if (points.length === 1) {
      chunkExpressions.push(`"${unigramToken(points[0]!)}"`);
    } else {
      const phrase: string[] = [];
      for (let i = 0; i + 1 < points.length; i++) {
        phrase.push(bigramToken(points[i]!, points[i + 1]!));
      }
      chunkExpressions.push(`"${phrase.join(' ')}"`);
    }
  }
  if (!chunkExpressions.length) return null;
  return chunkExpressions.length === 1 ? chunkExpressions[0]! : `(${chunkExpressions.join(') AND (')})`;
}
