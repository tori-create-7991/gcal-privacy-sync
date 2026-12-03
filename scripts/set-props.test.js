var test = require('node:test');
var assert = require('node:assert');
var setProps = require('./set-props');

test('loadAllowedKeys reads the list from Properties.gs', function() {
  assert.deepStrictEqual(setProps.loadAllowedKeys(),
    ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET']);
});

test('parseEnv skips comments and blanks and strips quotes', function() {
  var env = setProps.parseEnv([
    '# comment',
    '',
    'GRAPH_TENANT_ID=abc',
    'GRAPH_CLIENT_ID = "def"',
    "GRAPH_CLIENT_SECRET='g=h'",
    'BROKEN',
  ].join('\n'));
  assert.deepStrictEqual(env, { GRAPH_TENANT_ID: 'abc', GRAPH_CLIENT_ID: 'def', GRAPH_CLIENT_SECRET: 'g=h' });
});

test('pickAllowed keeps only allowed non-empty keys', function() {
  var keys = ['A', 'B'];
  assert.deepStrictEqual(setProps.pickAllowed({ A: '1', B: '', C: '3' }, keys), { A: '1' });
  assert.throws(function() { setProps.pickAllowed({ C: '3' }, keys); });
});

test('buildRunArgs calls setScriptProperties in devMode', function() {
  var args = setProps.buildRunArgs('abc_DEF-1', { A: '1' });
  assert.deepStrictEqual(args.slice(0, 3), ['script', 'scripts', 'run']);
  assert.deepStrictEqual(JSON.parse(args[4]), { scriptId: 'abc_DEF-1' });
  assert.deepStrictEqual(JSON.parse(args[6]), {
    function: 'setScriptProperties', parameters: [{ A: '1' }], devMode: true,
  });
  assert.throws(function() { setProps.buildRunArgs(null, { A: '1' }); });
  assert.throws(function() { setProps.buildRunArgs('a b', { A: '1' }); });
});

test('readRunResult returns key names or throws on errors', function() {
  assert.deepStrictEqual(
    setProps.readRunResult(JSON.stringify({ done: true, response: { result: { keys: ['A'] } } })),
    ['A']
  );
  assert.throws(function() {
    setProps.readRunResult(JSON.stringify({ error: { message: 'boom', details: [{ errorMessage: 'key is not allowed: X' }] } }));
  }, /boom \/ key is not allowed: X/);
  assert.throws(function() { setProps.readRunResult('not json'); });
  assert.throws(function() { setProps.readRunResult('{}'); });
});

test('runGws never puts secret values into its error message', function() {
  var secret = 's3cr3t-value';
  var args = setProps.buildRunArgs('id', { GRAPH_CLIENT_SECRET: secret });
  var failingExec = function(cmd, argv) {
    var e = new Error('Command failed: ' + cmd + ' ' + argv.join(' '));
    e.status = 2;
    e.stderr = 'bad request ' + secret;
    e.stdout = '{"error":{"message":"echo ' + secret + '"}}';
    throw e;
  };
  assert.throws(function() { setProps.runGws(args, [secret], failingExec); }, function(err) {
    assert.strictEqual(err.message.indexOf(secret), -1);
    assert.match(err.message, /exit 2/);
    assert.match(err.message, /bad request \*\*\*/);
    return true;
  });
  assert.strictEqual(setProps.runGws(args, [secret], function() { return 'ok'; }), 'ok');
});

test('redact hides every occurrence and ignores empty secrets', function() {
  assert.strictEqual(setProps.redact('a x b x', ['x', '']), 'a *** b ***');
  assert.strictEqual(setProps.redact(undefined, ['x']), '');
});

test('parseArgs reads options and rejects unknown ones', function() {
  var opts = setProps.parseArgs(['--dry-run', '--env', 'x.env', '--script-id', 'id']);
  assert.strictEqual(opts.dryRun, true);
  assert.strictEqual(opts.env, 'x.env');
  assert.strictEqual(opts.scriptId, 'id');
  assert.throws(function() { setProps.parseArgs(['--nope']); });
});
