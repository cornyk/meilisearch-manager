// Lossless JSON (json.js), display helpers (format.js) and the API routes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./harness.js');

const { run } = load();
const call = (name, ...args) => run(`(...a) => ${name}(...a)`)(...args);

test('JSON keeps large integers, key order and odd keys', () => {
  const src = '{"b":12345678901234567890,"a":[1,-0.5e+2,true,false,null,"\\u4e2d\\"\\\\"],"10":1,"__proto__":{"x":1},"e":{},"l":[]}';
  const round = run('(s) => toJSONText(parseJSON(s))')(src);
  assert.ok(round.includes('12345678901234567890'));
  assert.ok(round.includes('"__proto__":{"x":1}'), 'no prototype is changed');
  assert.ok(round.includes('[1,-50,true,false,null,"中\\"\\\\"]'));
  assert.equal(run('(s) => rawOf(parseJSON(s))')(src), src, 'the raw text is kept as it was');
  assert.equal(run('(s) => rawOf([parseJSON(s)].slice(0, 1)[0].e)')(src), '{}');
  assert.equal(run('toJSONText({ a: undefined, n: NaN, b: [], c: { d: 1 } }, 2)'), '{\n  "n": null,\n  "b": [],\n  "c": {\n    "d": 1\n  }\n}');
  assert.equal(run("String(parseJSON('9007199254740993'))"), '9007199254740993');
  assert.equal(run("typeof parseJSON('9007199254740991')"), 'number');
  assert.equal(run("JSON.stringify({ n: 1 }) === toJSONText({ n: 1 })"), true);
});

test('bad JSON is refused like JSON.parse does', () => {
  for (const s of ['', '{', '{a:1}', '{"a" 1}', '{"a":1 "b"}', '[1 2]', '[1,]', '"x', '"a\nb"', '01', '1.', '-', '1e', 'tru', '1 2', '{"a":1,}', '"\\x"']) {
    assert.throws(() => JSON.parse(s), s);
    assert.throws(() => call('parseJSON', s), undefined, s);
  }
  for (const s of [' 1 ', '"a"', '[ ]', '{ }', '-0', '1E5', '"\\u0041\\n"', '[[],{}]']) assert.equal(call('toJSONText', call('parseJSON', s)), JSON.stringify(JSON.parse(s)), s);
});

test('re-indenting changes only white space', () => {
  const src = '{"id":12345678901234567890,"f":1.0,"e":[ ],"o":{ },"a":[1,{"s":"a, b: {\\"x\\"}"}]}';
  const out = call('prettyText', src);
  assert.equal(out, '{\n  "id": 12345678901234567890,\n  "f": 1.0,\n  "e": [],\n  "o": {},\n  "a": [\n    1,\n    {\n      "s": "a, b: {\\"x\\"}"\n    }\n  ]\n}');
  assert.equal(call('prettyText', out), out);
  assert.equal(call('prettyText', 'not json'), 'not json');
});

test('previews and comparison', () => {
  assert.equal(call('preview', undefined), '');
  assert.equal(call('preview', 'a\n  b'), 'a b');
  assert.equal(call('preview', [1, 'x']), '[1,"x"]');
  assert.equal(call('preview', 'x'.repeat(300)).length, 201);
  assert.equal(call('sameJSON', { a: [1] }, { a: [1] }), true);
  assert.equal(call('sameJSON', { a: [1] }, { a: ['1'] }), false);
});

test('highlighting keeps the text and never lets markup through', () => {
  const src = '{"a<b>": "x & y", "n": -1.5, "t": true, "q": "\'"}';
  const html = call('highlight', src, 'json');
  assert.ok(!/<(?!\/?span)/.test(html));
  for (const cls of ['tk-key', 'tk-str', 'tk-num', 'tk-lit']) assert.ok(html.includes(cls));
  assert.equal(call('highlight', '<b>', 'text'), '&lt;b&gt;');
  assert.equal(call('highlight', null), '');
  assert.ok(!call('highlight', '"' + 'a'.repeat(300 * 1024) + '"', 'json').includes('span'));
});

test('durations, numbers, sizes, versions, lists', () => {
  for (const [s, want] of [[0, '0s'], [61, '1m 1s'], [60, '1m'], [3600, '1h'], [7500, '2h 5m'], [86400, '1d'], [273600, '3d 4h'], [null, '']]) assert.equal(call('fmtDur', s), want);
  for (const [n, want] of [[1234567, '1,234,567'], [null, ''], ['', ''], ['abc', 'abc']]) assert.equal(call('fmtNum', n), want);
  for (const [n, want] of [[10, '10 B'], [1536, '1.5 KB'], [20480, '20 KB'], [3 * 1024 ** 4, '3.0 TB'], [null, '']]) assert.equal(call('fmtSize', n), want);
  for (const [a, b, sign] of [['1.20.0', '1.9.9', 1], ['1.20.0', '1.20.0-rc.1', 0], ['', '1.0.0', -1], ['2', '1.60.1', 1]]) assert.equal(Math.sign(call('verCmp', a, b)), sign, `${a} ${b}`);
  assert.equal(call('splitList', ' a, _geoPoint(48.8, 2.3):asc ,, b').join('|'), 'a|_geoPoint(48.8, 2.3):asc|b');
  assert.equal(call('splitList', null).length, 0);
  assert.equal(call('kebab', 'searchCutoffMs'), 'search-cutoff-ms');
});

test('every body template belongs to a route', () => {
  const routes = run('API_ROUTES.map((r) => r[0] + " " + r[1])');
  for (const k of run('Object.keys(BODY_TEMPLATES)')) assert.ok(routes.includes(k), k);
  assert.equal(new Set(routes).size, routes.length, 'no route twice');
});
