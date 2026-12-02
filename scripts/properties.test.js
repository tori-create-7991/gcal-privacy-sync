var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');

/** Properties.gs を、PropertiesService の偽物と一緒に評価する */
function loadProperties() {
  var store = {};
  var context = vm.createContext({
    PropertiesService: {
      getScriptProperties: function() {
        return {
          setProperties: function(props, deleteAllOthers) {
            store.lastDeleteAllOthers = deleteAllOthers;
            Object.keys(props).forEach(function(key) { store[key] = props[key]; });
          },
        };
      },
    },
  });
  var file = path.join(ROOT, 'src', 'Properties.gs');
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { context: context, store: store };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

var VALID = {
  GRAPH_TENANT_ID: 'tenant',
  GRAPH_CLIENT_ID: 'client',
  GRAPH_CLIENT_SECRET: 'secret',
};

test('validatePropsPayload_ accepts allowed string values', function() {
  var gas = loadProperties().context;
  assert.deepStrictEqual(
    plain(gas.validatePropsPayload_(VALID, gas.GRAPH_PROPERTY_KEYS)),
    ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET']
  );
  assert.deepStrictEqual(
    plain(gas.validatePropsPayload_({ GRAPH_CLIENT_ID: 'x' }, gas.GRAPH_PROPERTY_KEYS)),
    ['GRAPH_CLIENT_ID']
  );
});

test('validatePropsPayload_ rejects unknown keys, non-strings and empty payloads', function() {
  var gas = loadProperties().context;
  var keys = gas.GRAPH_PROPERTY_KEYS;
  assert.throws(function() { gas.validatePropsPayload_({ OTHER: 'x' }, keys); }, /OTHER/);
  assert.throws(function() { gas.validatePropsPayload_({ GRAPH_CLIENT_ID: 1 }, keys); }, /GRAPH_CLIENT_ID/);
  assert.throws(function() { gas.validatePropsPayload_({ GRAPH_CLIENT_ID: '' }, keys); }, /GRAPH_CLIENT_ID/);
  assert.throws(function() { gas.validatePropsPayload_({}, keys); });
  assert.throws(function() { gas.validatePropsPayload_(null, keys); });
  assert.throws(function() { gas.validatePropsPayload_(['GRAPH_CLIENT_ID'], keys); });
});

test('setScriptProperties stores values without deleting others and returns only key names', function() {
  var loaded = loadProperties();
  var result = plain(loaded.context.setScriptProperties(VALID));
  assert.deepStrictEqual(result, { keys: ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET'] });
  assert.strictEqual(JSON.stringify(result).indexOf('secret'), -1);
  assert.strictEqual(loaded.store.GRAPH_CLIENT_SECRET, 'secret');
  assert.strictEqual(loaded.store.lastDeleteAllOthers, false);
});

test('setScriptProperties writes nothing when validation fails', function() {
  var loaded = loadProperties();
  assert.throws(function() {
    loaded.context.setScriptProperties({ GRAPH_CLIENT_ID: 'x', OTHER: 'y' });
  });
  assert.strictEqual(loaded.store.GRAPH_CLIENT_ID, undefined);
});
