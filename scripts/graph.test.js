var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');

function loadGraph() {
  var context = vm.createContext({});
  var file = path.join(ROOT, 'src', 'Graph.gs');
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('buildCalendarViewUrl_ encodes the window as UTC ISO strings', function() {
  var gas = loadGraph();
  var url = gas.buildCalendarViewUrl_(
    new Date('2026-12-01T00:00:00Z'),
    new Date('2026-12-08T00:00:00Z')
  );
  assert.strictEqual(
    url,
    'https://graph.microsoft.com/v1.0/me/calendarView' +
      '?startDateTime=2026-12-01T00%3A00%3A00.000Z' +
      '&endDateTime=2026-12-08T00%3A00%3A00.000Z' +
      '&%24select=subject%2Cstart%2Cend%2CshowAs&%24top=100'
  );
});

test('buildCalendarViewUrl_ rejects an empty or reversed window', function() {
  var gas = loadGraph();
  var d = new Date('2026-12-01T00:00:00Z');
  assert.throws(function() { gas.buildCalendarViewUrl_(d, d); });
  assert.throws(function() { gas.buildCalendarViewUrl_(new Date('2026-12-02T00:00:00Z'), d); });
  assert.throws(function() { gas.buildCalendarViewUrl_('2026-12-01', d); });
});

test('buildGraphEndpoints_ uses the tenant-specific v2.0 endpoints', function() {
  var gas = loadGraph();
  assert.deepStrictEqual(plain(gas.buildGraphEndpoints_('my-tenant')), {
    authorizationUrl: 'https://login.microsoftonline.com/my-tenant/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/my-tenant/oauth2/v2.0/token',
  });
  assert.throws(function() { gas.buildGraphEndpoints_(''); });
  assert.throws(function() { gas.buildGraphEndpoints_('a/b'); });
});

test('summarizeGraphResponse_ returns counts and names only', function() {
  var gas = loadGraph();
  var summary = plain(gas.summarizeGraphResponse_({
    value: [
      { name: 'Calendar', id: 'secret-id', owner: { address: 'a@example.com' } },
      { subject: 'Meeting', id: 'x' },
      {},
    ],
    '@odata.nextLink': 'https://graph.microsoft.com/next',
  }));
  assert.deepStrictEqual(summary, { count: 3, names: ['Calendar', 'Meeting', '(no name)'], hasMore: true });
});

test('summarizeGraphResponse_ rejects unexpected shapes', function() {
  var gas = loadGraph();
  assert.throws(function() { gas.summarizeGraphResponse_({}); });
  assert.throws(function() { gas.summarizeGraphResponse_(null); });
  assert.deepStrictEqual(plain(gas.summarizeGraphResponse_({ value: [] })), { count: 0, names: [], hasMore: false });
});
