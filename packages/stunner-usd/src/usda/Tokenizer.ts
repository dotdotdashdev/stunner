// USDA tokenizer — see USD Core Spec §16.2.
//
// Produces a stream of typed tokens from a UTF-8 string source. The tokenizer
// is deliberately permissive (it accepts more than strict USDA) but precise
// about literal forms (numbers, strings, asset paths, prim paths) so the
// parser can rely on token shape rather than re-scanning text.

export type TokenKind =
  | 'ident'        // identifier or keyword
  | 'string'       // "..." or '...' (single-line) or """...""" / '''...''' (multi-line)
  | 'asset'        // @...@ or @@@...@@@ (triple-at)
  | 'path'         // </...> prim/property path
  | 'number'       // integer or float literal (sign included)
  | 'punct'        // single-char or multi-char punctuation
  | 'eof';

export type Token = {
  readonly kind: TokenKind;
  readonly value: string;
  /** 0-based byte offset into source. */
  readonly start: number;
  /** Exclusive end offset. */
  readonly end: number;
  readonly line: number;
  readonly col: number;
};

export class UsdaTokenizerError extends Error {
  readonly line: number;
  readonly col: number;
  constructor(message: string, line: number, col: number) {
    super(`USDA tokenizer error at line ${line}:${col}: ${message}`);
    this.line = line;
    this.col = col;
  }
}

const PUNCT_SINGLE = new Set(['(', ')', '[', ']', '{', '}', '=', ',', ':', '.', ';']);

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isIdentStart = (c: string): boolean =>
  (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
const isIdentCont = (c: string): boolean => isIdentStart(c) || isDigit(c);

export class UsdaTokenizer {
  private readonly src: string;
  private pos = 0;
  private line = 1;
  private col = 1;

  constructor(source: string) {
    this.src = source;
  }

  next(): Token {
    this.skipWhitespaceAndComments();
    if (this.pos >= this.src.length) {
      return this.makeToken('eof', '', this.pos, this.pos);
    }
    const startLine = this.line;
    const startCol = this.col;
    const start = this.pos;
    const ch = this.src[this.pos]!;

    // String literals
    if (ch === '"' || ch === "'") {
      return this.readString(ch, start, startLine, startCol);
    }

    // Asset path literals
    if (ch === '@') {
      return this.readAsset(start, startLine, startCol);
    }

    // Prim path literals: </Foo/Bar.attr>
    if (ch === '<') {
      return this.readPath(start, startLine, startCol);
    }

    // Numbers (with optional leading sign)
    if (isDigit(ch) || ((ch === '-' || ch === '+') && this.isNumberStart(this.pos + 1))) {
      return this.readNumber(start, startLine, startCol);
    }

    // Identifiers
    if (isIdentStart(ch)) {
      return this.readIdent(start, startLine, startCol);
    }

    // Multi-char punctuation: '->'
    if (ch === '-' && this.src[this.pos + 1] === '>') {
      this.advance(2);
      return this.makeTokenAt('punct', '->', start, this.pos, startLine, startCol);
    }

    // Single-char punctuation
    if (PUNCT_SINGLE.has(ch)) {
      this.advance(1);
      return this.makeTokenAt('punct', ch, start, this.pos, startLine, startCol);
    }

    throw new UsdaTokenizerError(`unexpected character '${ch}'`, startLine, startCol);
  }

  /** Peek without consuming. Returns a fresh tokenizer state-restoring read. */
  peek(): Token {
    const savedPos = this.pos;
    const savedLine = this.line;
    const savedCol = this.col;
    const tok = this.next();
    this.pos = savedPos;
    this.line = savedLine;
    this.col = savedCol;
    return tok;
  }

  // -- low-level helpers ------------------------------------------------------

  private advance(n: number): void {
    for (let i = 0; i < n; i += 1) {
      const c = this.src[this.pos];
      if (c === '\n') {
        this.line += 1;
        this.col = 1;
      } else {
        this.col += 1;
      }
      this.pos += 1;
    }
  }

  private isNumberStart(p: number): boolean {
    const c = this.src[p];
    if (c === undefined) return false;
    if (isDigit(c)) return true;
    if (c === '.' && isDigit(this.src[p + 1] ?? '')) return true;
    return false;
  }

  private skipWhitespaceAndComments(): void {
    let progress = true;
    while (progress) {
      progress = false;
      while (this.pos < this.src.length) {
        const c = this.src[this.pos]!;
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
          this.advance(1);
          progress = true;
        } else {
          break;
        }
      }
      // Single-line comment: # ... \n
      if (this.src[this.pos] === '#') {
        while (this.pos < this.src.length && this.src[this.pos] !== '\n') {
          this.advance(1);
        }
        progress = true;
      }
      // Block comment: /* ... */
      if (this.src[this.pos] === '/' && this.src[this.pos + 1] === '*') {
        this.advance(2);
        while (
          this.pos < this.src.length
          && !(this.src[this.pos] === '*' && this.src[this.pos + 1] === '/')
        ) {
          this.advance(1);
        }
        if (this.pos < this.src.length) {
          this.advance(2);
        }
        progress = true;
      }
    }
  }

  private readIdent(start: number, line: number, col: number): Token {
    while (this.pos < this.src.length && isIdentCont(this.src[this.pos]!)) {
      this.advance(1);
    }
    return this.makeTokenAt('ident', this.src.slice(start, this.pos), start, this.pos, line, col);
  }

  private readNumber(start: number, line: number, col: number): Token {
    // Optional sign already at start position; consume it.
    if (this.src[this.pos] === '+' || this.src[this.pos] === '-') {
      this.advance(1);
    }
    let sawDot = false;
    let sawExp = false;
    while (this.pos < this.src.length) {
      const c = this.src[this.pos]!;
      if (isDigit(c)) {
        this.advance(1);
      } else if (c === '.' && !sawDot && !sawExp) {
        sawDot = true;
        this.advance(1);
      } else if ((c === 'e' || c === 'E') && !sawExp) {
        sawExp = true;
        sawDot = true;
        this.advance(1);
        if (this.src[this.pos] === '+' || this.src[this.pos] === '-') {
          this.advance(1);
        }
      } else {
        break;
      }
    }
    // Special tokens 'inf', 'nan' may follow a sign; allow textual fallthrough
    // when the slice is just '+' or '-'. The parser handles those via ident.
    return this.makeTokenAt('number', this.src.slice(start, this.pos), start, this.pos, line, col);
  }

  private readString(quote: string, start: number, line: number, col: number): Token {
    // Detect triple-quote opener
    const triple = this.src[this.pos + 1] === quote && this.src[this.pos + 2] === quote;
    if (triple) {
      this.advance(3);
      const valStart = this.pos;
      while (this.pos < this.src.length) {
        if (
          this.src[this.pos] === quote
          && this.src[this.pos + 1] === quote
          && this.src[this.pos + 2] === quote
        ) {
          const value = this.src.slice(valStart, this.pos);
          this.advance(3);
          return this.makeTokenAt('string', value, start, this.pos, line, col);
        }
        this.advance(1);
      }
      throw new UsdaTokenizerError('unterminated triple-quoted string', line, col);
    }

    this.advance(1);
    let value = '';
    while (this.pos < this.src.length) {
      const c = this.src[this.pos]!;
      if (c === quote) {
        this.advance(1);
        return this.makeTokenAt('string', value, start, this.pos, line, col);
      }
      if (c === '\\' && this.pos + 1 < this.src.length) {
        const esc = this.src[this.pos + 1]!;
        this.advance(2);
        switch (esc) {
          case 'n': value += '\n'; break;
          case 't': value += '\t'; break;
          case 'r': value += '\r'; break;
          case '\\': value += '\\'; break;
          case "'": value += "'"; break;
          case '"': value += '"'; break;
          case 'x': {
            const hex = this.src.slice(this.pos, this.pos + 2);
            this.advance(2);
            value += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          default: value += esc; break;
        }
        continue;
      }
      if (c === '\n') {
        throw new UsdaTokenizerError('unterminated string literal', line, col);
      }
      value += c;
      this.advance(1);
    }
    throw new UsdaTokenizerError('unterminated string literal', line, col);
  }

  private readAsset(start: number, line: number, col: number): Token {
    // Triple-at form: @@@...@@@ allows embedded '@' characters.
    if (this.src[this.pos + 1] === '@' && this.src[this.pos + 2] === '@') {
      this.advance(3);
      const valStart = this.pos;
      while (this.pos < this.src.length) {
        if (
          this.src[this.pos] === '@'
          && this.src[this.pos + 1] === '@'
          && this.src[this.pos + 2] === '@'
        ) {
          const value = this.src.slice(valStart, this.pos);
          this.advance(3);
          return this.makeTokenAt('asset', value, start, this.pos, line, col);
        }
        this.advance(1);
      }
      throw new UsdaTokenizerError('unterminated @@@ asset path', line, col);
    }
    this.advance(1);
    const valStart = this.pos;
    while (this.pos < this.src.length && this.src[this.pos] !== '@') {
      this.advance(1);
    }
    if (this.pos >= this.src.length) {
      throw new UsdaTokenizerError('unterminated asset path', line, col);
    }
    const value = this.src.slice(valStart, this.pos);
    this.advance(1);
    return this.makeTokenAt('asset', value, start, this.pos, line, col);
  }

  private readPath(start: number, line: number, col: number): Token {
    this.advance(1);
    const valStart = this.pos;
    while (this.pos < this.src.length && this.src[this.pos] !== '>') {
      this.advance(1);
    }
    if (this.pos >= this.src.length) {
      throw new UsdaTokenizerError('unterminated <path>', line, col);
    }
    const value = this.src.slice(valStart, this.pos);
    this.advance(1);
    return this.makeTokenAt('path', value, start, this.pos, line, col);
  }

  private makeToken(kind: TokenKind, value: string, start: number, end: number): Token {
    return { kind, value, start, end, line: this.line, col: this.col };
  }

  private makeTokenAt(
    kind: TokenKind,
    value: string,
    start: number,
    end: number,
    line: number,
    col: number,
  ): Token {
    return { kind, value, start, end, line, col };
  }
}
