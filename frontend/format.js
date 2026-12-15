// Display helpers: JSON highlighting, durations, numbers, sizes.

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Texts larger than this are shown without highlighting (it gets slow).
const HIGHLIGHT_LIMIT = 256 * 1024;

const JSON_TOKENS = /("(?:[^"\\\n]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;

function highlightJSON(text) {
  let out = '';
  let last = 0;
  text.replace(JSON_TOKENS, (m, str, colon, lit, num, offset) => {
    out += escapeHtml(text.slice(last, offset));
    if (str) out += colon ? `<span class="tk-key">${escapeHtml(str)}</span>${colon}` : `<span class="tk-str">${escapeHtml(str)}</span>`;
    else if (lit) out += `<span class="tk-lit">${lit}</span>`;
    else if (num) out += `<span class="tk-num">${num}</span>`;
    last = offset + m.length;
    return m;
  });
  return out + escapeHtml(text.slice(last));
}

function highlight(text, syntax) {
  if (text == null) return '';
  if (text.length > HIGHLIGHT_LIMIT) return escapeHtml(text);
  if (syntax === 'json') return highlightJSON(text);
  return escapeHtml(text);
}

// Durations in seconds: "45s", "3m 12s", "2h 5m", "3d 4h".
function fmtDur(sec) {
  if (sec == null || isNaN(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + 's';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (d) return d + 'd' + (h ? ' ' + h + 'h' : '');
  if (h) return h + 'h' + (m ? ' ' + m + 'm' : '');
  return m + 'm' + (s ? ' ' + s + 's' : '');
}

function fmtNum(n) {
  if (n == null || n === '' || isNaN(n)) return n ?? '';
  return Number(n).toLocaleString('en-US');
}

function fmtSize(n) {
  if (n == null || isNaN(n)) return '';
  n = Number(n);
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i];
}
