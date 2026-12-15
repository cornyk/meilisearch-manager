// Lossless JSON for the UI. Meilisearch documents may hold integers beyond
// 2^53 (IDs) that JSON.parse would round, and the key order of a document
// matters to the people reading it. parseJSON keeps such integers as BigNum
// and gives every parsed object a hidden __raw property with its source text,
// so documents can be shown and edited exactly as stored.

class BigNum {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
  toJSON() { return this; } // handled by toJSONText
}

function parseJSON(text) {
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t')) i++; };
  const fail = (msg) => { throw new SyntaxError(`${msg} at position ${i}`); };
  function value() {
    ws();
    const c = text[i];
    if (c === '{') return object();
    if (c === '[') return array();
    if (c === '"') return string();
    if (c === '-' || (c >= '0' && c <= '9')) return number();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return false; }
    if (text.startsWith('null', i)) { i += 4; return null; }
    return fail(c === undefined ? 'Unexpected end of JSON' : `Unexpected token ${c}`);
  }
  function object() {
    const start = i++;
    const o = {};
    ws();
    if (text[i] === '}') { i++; return withRaw(o, start); }
    for (;;) {
      ws();
      if (text[i] !== '"') fail('Expected a property name');
      const k = string();
      ws();
      if (text[i++] !== ':') { i--; fail('Expected ":"'); }
      // defineProperty: a key named __proto__ must not change the prototype.
      Object.defineProperty(o, k, { value: value(), enumerable: true, writable: true, configurable: true });
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; return withRaw(o, start); }
      fail('Expected "," or "}"');
    }
  }
  function withRaw(o, start) {
    Object.defineProperty(o, '__raw', { value: text.slice(start, i), enumerable: false });
    return o;
  }
  function array() {
    i++;
    const a = [];
    ws();
    if (text[i] === ']') { i++; return a; }
    for (;;) {
      a.push(value());
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; return a; }
      fail('Expected "," or "]"');
    }
  }
  function string() {
    const start = ++i;
    let simple = true;
    while (i < n && text[i] !== '"') {
      const ch = text.charCodeAt(i);
      if (ch < 0x20) fail('Bad control character in string');
      if (text[i] === '\\') { simple = false; i += 2; } else i++;
    }
    if (i >= n) fail('Unterminated string');
    const s = text.slice(start, i++);
    return simple ? s : JSON.parse('"' + s + '"');
  }
  function number() {
    const start = i;
    if (text[i] === '-') i++;
    while (i < n && /[0-9]/.test(text[i])) i++;
    let int = true;
    if (text[i] === '.') { int = false; i++; while (i < n && /[0-9]/.test(text[i])) i++; }
    if (text[i] === 'e' || text[i] === 'E') { int = false; i++; if (text[i] === '+' || text[i] === '-') i++; while (i < n && /[0-9]/.test(text[i])) i++; }
    const s = text.slice(start, i);
    if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(s)) fail('Bad number');
    const v = Number(s);
    return int && !Number.isSafeInteger(v) ? new BigNum(s) : v;
  }
  const v = value();
  ws();
  if (i < n) fail('Unexpected data after JSON');
  return v;
}

// toJSONText serializes like JSON.stringify, writing BigNum digits as they are.
// Objects are written from their values (not __raw), so edits are kept.
function toJSONText(v, indent = 0) {
  const pad = (d) => (indent ? '\n' + ' '.repeat(indent * d) : '');
  const out = (x, d) => {
    if (x instanceof BigNum) return x.text;
    if (x === null || x === undefined) return 'null';
    if (typeof x === 'number') return Number.isFinite(x) ? String(x) : 'null';
    if (typeof x === 'boolean') return String(x);
    if (typeof x === 'string') return JSON.stringify(x);
    if (Array.isArray(x)) {
      if (!x.length) return '[]';
      return '[' + x.map((y) => pad(d + 1) + out(y, d + 1)).join(',') + pad(d) + ']';
    }
    const keys = Object.keys(x).filter((k) => x[k] !== undefined);
    if (!keys.length) return '{}';
    return '{' + keys.map((k) => pad(d + 1) + JSON.stringify(k) + (indent ? ': ' : ':') + out(x[k], d + 1)).join(',') + pad(d) + '}';
  };
  return out(v, 0);
}

// prettyText re-indents JSON text without parsing it (numbers and key order
// stay exactly as written). Text that is not JSON comes back unchanged.
function prettyText(text, indent = 2) {
  try { parseJSON(text); } catch (e) { return text; }
  let out = '', depth = 0, inStr = false;
  const nl = () => '\n' + ' '.repeat(depth * indent);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += text[++i]; } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === ' ' || c === '\n' || c === '\r' || c === '\t') continue;
    if (c === '{' || c === '[') {
      // Keep empty containers on one line.
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === (c === '{' ? '}' : ']')) { out += c + text[j]; i = j; continue; }
      depth++; out += c + nl(); continue;
    }
    if (c === '}' || c === ']') { depth--; out += nl() + c; continue; }
    if (c === ',') { out += ',' + nl(); continue; }
    if (c === ':') { out += ': '; continue; }
    out += c;
  }
  return out;
}

// rawOf returns the exact JSON text of a parsed value.
function rawOf(v) { return v && typeof v === 'object' && !Array.isArray(v) && v.__raw ? v.__raw : toJSONText(v); }

// preview is a one-line rendering of a value for table cells.
function preview(v, max = 200) {
  let s;
  if (v === undefined) return '';
  if (typeof v === 'string') s = v;
  else s = toJSONText(v);
  s = s.replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// sameJSON compares two parsed values by content.
function sameJSON(a, b) { return toJSONText(a) === toJSONText(b); }
