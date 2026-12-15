// A small fake Meilisearch behind the fake backend, for app.test.js and
// views.test.js. Answers are set per route: http['GET /stats'] = (query, body,
// conn) => value.
'use strict';
const { load, settle } = require('./harness.js');

const CONNS = [{ name: 'a', url: 'http://h1' }, { name: 'b', url: 'http://h2', readOnly: true }];
const state = (connections = CONNS, kept = [], more = {}) => ({ configPath: '/c.yaml', error: '', created: false, connections, kept, ...more });

const SETTINGS = {
  stopWords: ['the'], rankingRules: ['words', 'typo'], filterableAttributes: ['genre'], distinctAttribute: null, searchCutoffMs: null,
  proximityPrecision: 'byWord', prefixSearch: 'indexingTime', facetSearch: true, synonyms: {}, faceting: { maxValuesPerFacet: 100 },
  embedders: { small: { source: 'openAi', apiKey: 'XXX', model: 'm1' } }, somethingNew: { x: 1 },
};
const DOCS = '{"results":[{"id":12345678901234567890,"title":"One"},{"id":2,"title":"Two","year":1999}],"total":1200,"offset":0,"limit":20}';

const routes = () => ({
  'GET /stats': () => ({ databaseSize: 2048, usedDatabaseSize: 1024, lastUpdate: '2026-01-02T03:04:05Z', indexes: { movies: { numberOfDocuments: 1200 }, songs: { numberOfDocuments: 34, isIndexing: true } } }),
  'GET /indexes': () => ({ results: [{ uid: 'movies', primaryKey: 'id' }, { uid: 'songs', primaryKey: null }], total: 2 }),
  'GET /tasks': () => ({ results: [{ uid: 5, status: 'succeeded', type: 'documentAdditionOrUpdate', details: {} }], total: 1, next: null }),
  'POST /indexes/movies/documents/fetch': () => DOCS,
  'POST /indexes/songs/documents/fetch': () => ({ results: [], total: 0 }),
  'POST /indexes/movies/search': () => ({ hits: [{ id: 2, title: 'Two' }], estimatedTotalHits: 1 }),
  'GET /indexes/movies/settings': () => SETTINGS,
  'GET /indexes/songs/settings': () => SETTINGS,
  'GET /indexes/movies/settings/embedders': () => SETTINGS.embedders,
  'GET /indexes/movies/stats': () => ({ numberOfDocuments: 4, fieldDistribution: { title: 3, id: 4 } }),
  'GET /keys': () => ({ results: [{ uid: 'k1', key: 'abcdefghijkl', name: 'Search', actions: ['search'], indexes: ['*'], expiresAt: null }], total: 1 }),
  'GET /webhooks': () => ({ results: [{ uuid: 'w1', url: 'http://x', headers: { a: '1' } }] }),
  'GET /network': () => ({ self: null }),
});

// tasks answers every change with task 7, which goes through the given states.
function tasks(states) {
  const left = states.slice();
  const add = () => ({ taskUid: 7 });
  return {
    'GET /tasks/7': () => ({ uid: 7, status: left.length > 1 ? left.shift() : left[0] }),
    '*': add,
  };
}

// start loads the page up to the list of connections. The page gets:
//   http             the routes, to change answers
//   requests(route)  the requests sent to a route as [query, body, connection]
async function start(backend = {}, options = {}, http = {}) {
  const all = { ...routes(), ...tasks(['succeeded']), ...http };
  const sent = [];
  const handle = (conn, method, path, body) => {
    const [route, query] = path.split('?');
    const key = method + ' ' + route;
    sent.push([key, query ? '?' + query : '', body, conn]);
    const fn = all[key] || (method === 'GET' ? null : all['*']);
    if (!fn) return Promise.reject('no such route ' + key);
    return Promise.resolve(fn(new URLSearchParams(query), body, conn)).then((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
  };
  const p = load({
    ...options,
    backend: {
      GetSettings: () => ({ theme: 'dark', language: 'en' }), ApplyLanguage: () => null, LoadConfig: () => state(), SaveSettings: (s) => s,
      Connect: () => ({ server: { version: '1.57.0', experimental: '{"metrics":false,"network":true}' } }), Disconnect: () => null,
      Call: handle,
      ConsoleSend: (conn, r) => handle(conn, r.method, r.path, r.body).then((body) => ({ status: 200, body, headers: [['Content-Type', 'application/json']] })),
      ...backend,
    },
  });
  p.http = all;
  p.requests = (route) => sent.filter((r) => r[0] === route).map((r) => r.slice(1));
  const ready = p.ui.init();
  await p.advance(100);
  await ready;
  return p;
}
async function open(http, backend, options) {
  const p = await start(backend, options, http);
  await p.ui.selectConn('a');
  await settle();
  return p;
}
// index opens a tab of the index "movies".
async function index(tab, http, backend) {
  const p = await open(http, backend);
  p.ui.tab = tab;
  p.ui.go('index', 'movies');
  await settle();
  return p;
}

module.exports = { CONNS, SETTINGS, state, start, open, index, tasks };
