var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var zlib = require('zlib');
var childProcess = require('child_process');

var pkg = require('./build-flow-package.js');

var SCRIPT = path.join(__dirname, 'build-flow-package.js');
var FLOW_DIR = 'Microsoft.Flow/flows/00000000-0000-0000-0000-000000000001/';
var SOURCE_ID = 'source@group.calendar.google.com';
var TARGET_ID = 'target@group.calendar.google.com';
var OPTS = { googleSource: SOURCE_ID, googleTarget: TARGET_ID };
var MARKER = '[OutlookSync]';
var GOOGLE_API = '/providers/Microsoft.PowerApps/apis/shared_googlecalendar';

/** 中央ディレクトリをたどって {name: Buffer} を返す */
function readZip(buf) {
  var end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  var count = buf.readUInt16LE(end + 10);
  var pos = buf.readUInt32LE(end + 16);
  var files = {};
  for (var i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(pos), 0x02014b50);
    var compressedSize = buf.readUInt32LE(pos + 20);
    var nameLength = buf.readUInt16LE(pos + 28);
    var localOffset = buf.readUInt32LE(pos + 42);
    var name = buf.toString('utf8', pos + 46, pos + 46 + nameLength);
    var dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    files[name] = zlib.inflateRawSync(buf.subarray(dataStart, dataStart + compressedSize));
    assert.strictEqual(buf.readUInt32LE(pos + 16), crc32(files[name]), 'CRC mismatch for ' + name);
    assert.strictEqual(buf.readUInt32LE(pos + 24), files[name].length, 'size mismatch for ' + name);
    pos += 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
  return files;
}

/** 実装とは別のビット演算版 CRC-32 (テーブル実装の検証用) */
function crc32(buf) {
  var c = 0xffffffff;
  for (var i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (var k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectActions(actions, into) {
  Object.keys(actions).forEach(function(name) {
    into[name] = actions[name];
    if (actions[name].actions) collectActions(actions[name].actions, into);
  });
  return into;
}

function builtDefinition(options) {
  var entries = pkg.buildPackageEntries(Object.assign({}, OPTS, options));
  var entry = entries.filter(function(e) { return e.name === FLOW_DIR + 'definition.json'; })[0];
  return JSON.parse(entry.data);
}

test('buildZip round-trips entry names and contents', function() {
  var files = readZip(pkg.buildZip([
    { name: 'a.json', data: '{"a":1}' },
    { name: 'dir/b.txt', data: Buffer.from('予定あり'.repeat(100), 'utf8') },
  ]));
  assert.deepStrictEqual(Object.keys(files), ['a.json', 'dir/b.txt']);
  assert.strictEqual(files['a.json'].toString('utf8'), '{"a":1}');
  assert.strictEqual(files['dir/b.txt'].toString('utf8'), '予定あり'.repeat(100));
});

test('buildZip output passes an external zip integrity check', { skip: !hasUnzip() }, function() {
  var file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flowpkg-')), 't.zip');
  fs.writeFileSync(file, pkg.buildZip(pkg.buildPackageEntries(OPTS)));
  childProcess.execFileSync('unzip', ['-tq', file]);
});

function hasUnzip() {
  return childProcess.spawnSync('unzip', ['-v']).status === 0;
}

function actionsOf(options) {
  return builtDefinition(options).properties.definition.actions;
}

test('template keeps all three placeholders', function() {
  var raw = fs.readFileSync(pkg.TEMPLATE_PATH, 'utf8');
  ['__GOOGLE_SOURCE_ID__', '__GOOGLE_TARGET_ID__', '__OUTLOOK_CALENDAR_NAME__'].forEach(function(p) {
    assert.ok(raw.includes(p), p);
  });
});

test('every runAfter points to an action at the same level', function() {
  var template = JSON.parse(fs.readFileSync(pkg.TEMPLATE_PATH, 'utf8'));
  (function check(actions) {
    Object.keys(actions).forEach(function(name) {
      Object.keys(actions[name].runAfter).forEach(function(dep) {
        assert.ok(actions[dep], name + ' runs after unknown action ' + dep);
      });
      if (actions[name].actions) check(actions[name].actions);
    });
  })(template.properties.definition.actions);
});

test('expressions only reference actions that exist', function() {
  var template = JSON.parse(fs.readFileSync(pkg.TEMPLATE_PATH, 'utf8'));
  var all = collectActions(template.properties.definition.actions, {});
  var refs = JSON.stringify(template).match(/(?:body|outputs|items)\('([^']+)'\)/g) || [];
  assert.ok(refs.length > 0);
  refs.forEach(function(ref) {
    var name = /\('([^']+)'\)/.exec(ref)[1];
    assert.ok(all[name], 'expression references unknown action ' + name);
  });
});

test('both directions branch in parallel from the shared Outlook calendar lookup', function() {
  var actions = actionsOf();
  assert.deepStrictEqual(actions.G2O_Get_source_events.runAfter, { Outlook_calendar: ['Succeeded'] });
  assert.deepStrictEqual(actions.O2G_Get_source_events.runAfter, { Outlook_calendar: ['Succeeded'] });
  // 各方向のアクションは自分の方向のアクションか共通アクションだけを参照する(片方の失敗が他方を止めない)
  var shared = ['Window_start', 'Window_end', 'Get_calendars', 'Outlook_calendar'];
  var all = collectActions(actions, {});
  Object.keys(all).forEach(function(name) {
    var prefix = name.slice(0, 4);
    if (shared.indexOf(name) !== -1) return;
    assert.ok(prefix === 'G2O_' || prefix === 'O2G_', 'unexpected action ' + name);
    var refs = JSON.stringify(all[name]).match(/(?:body|outputs|items)\('([^']+)'\)/g) || [];
    refs.concat(Object.keys(all[name].runAfter).map(function(d) { return "x('" + d + "')"; })).forEach(function(ref) {
      var dep = /\('([^']+)'\)/.exec(ref)[1];
      assert.ok(dep.indexOf(prefix) === 0 || shared.indexOf(dep) !== -1, name + ' depends on ' + dep);
    });
  });
});

test('scheduled every 15 minutes without overlapping runs', function() {
  var trigger = builtDefinition().properties.definition.triggers.Recurrence;
  assert.deepStrictEqual(trigger.recurrence, { frequency: 'Minute', interval: 15 });
  assert.strictEqual(trigger.runtimeConfiguration.concurrency.runs, 1);
});

test('all reads use the same window', function() {
  var actions = actionsOf();
  [
    [actions.G2O_Get_source_events, 'timeMin', 'timeMax'],
    [actions.G2O_Get_target_events, 'startDateTimeUtc', 'endDateTimeUtc'],
    [actions.O2G_Get_source_events, 'startDateTimeUtc', 'endDateTimeUtc'],
    [actions.O2G_Get_target_events, 'timeMin', 'timeMax'],
  ].forEach(function(c) {
    assert.strictEqual(c[0].inputs.parameters[c[1]], "@outputs('Window_start')");
    assert.strictEqual(c[0].inputs.parameters[c[2]], "@outputs('Window_end')");
  });
});

// ---- Google → Outlook ----

test('G2O: reads the source Google calendar and skips copies made by Outlook to Google', function() {
  var actions = actionsOf();
  var get = actions.G2O_Get_source_events.inputs;
  assert.strictEqual(get.host.apiId, GOOGLE_API);
  assert.strictEqual(get.host.operationId, 'ListEvents');
  assert.strictEqual(get.parameters.calendarId, SOURCE_ID);
  var where = actions.G2O_Active_source_events.inputs.where;
  assert.match(where, /cancelled/);
  assert.match(where, /empty\(item\(\)\?\['start'\]\)/);
  assert.ok(where.includes("not(contains(coalesce(item()?['description'], ''), '" + MARKER + "'))"));
  // items が無い応答を空扱いにしない(コピー済みの一括削除を防ぐ)
  assert.strictEqual(actions.G2O_Active_source_events.inputs.from, "@body('G2O_Get_source_events')['items']");
  var select = actions.G2O_Source_events.inputs.select;
  assert.deepStrictEqual(Object.keys(select).sort(), ['end', 'showAs', 'start', 'subject']);
  // 24時間 = 864000000000 ticks を超えたら空き(GAS の FREE_IF_LONGER_THAN_HOURS と同じ判定)
  assert.match(select.showAs, /greater\(.*864000000000\), 'free', 'busy'\)/);
});

test('G2O: deletion only targets events tagged with the managed category', function() {
  var actions = actionsOf();
  assert.match(actions.G2O_Managed_events.inputs.where, /categories.*'GcalSync'/);
  assert.strictEqual(actions.G2O_To_delete.inputs.from, "@body('G2O_Managed_events')");
  assert.strictEqual(actions.G2O_Delete_stale.foreach, "@body('G2O_To_delete')");
  assert.strictEqual(actions.G2O_Delete_stale.actions.G2O_Delete_event.inputs.parameters.event, "@items('G2O_Delete_stale')?['id']");
  var params = actions.G2O_Create_new.actions.G2O_Create_event.inputs.parameters;
  assert.deepStrictEqual(params['item/categories'], ['GcalSync']);
  assert.strictEqual(params['item/showAs'], "@coalesce(items('G2O_Create_new')?['showAs'], 'busy')");
  assert.strictEqual(params.table, "@first(body('Outlook_calendar'))?['id']");
});

test('G2O: source and managed events are compared with the same key expression', function() {
  var actions = actionsOf();
  var key = actions.G2O_Source_keys.inputs.select.replace(/^@/, '');
  assert.match(key, /subject.*formatDateTime\(item\(\)\?\['start'\].*formatDateTime\(item\(\)\?\['end'\].*showAs/);
  assert.strictEqual(actions.G2O_Managed_keys.inputs.select, '@' + key);
  assert.strictEqual(actions.G2O_To_delete.inputs.where, "@not(contains(body('G2O_Source_keys'), " + key + '))');
  assert.strictEqual(actions.G2O_To_create.inputs.where, "@not(contains(body('G2O_Managed_keys'), " + key + '))');
  assert.strictEqual(actions.G2O_To_create.inputs.from, "@body('G2O_Source_events')");
});

// ---- Outlook → Google ----

test('O2G: reads the Outlook calendar and skips copies made by Google to Outlook', function() {
  var actions = actionsOf();
  assert.strictEqual(actions.O2G_Get_source_events.inputs.host.operationId, 'GetEventsCalendarViewV3');
  assert.strictEqual(actions.O2G_Get_source_events.inputs.parameters.calendarId, "@first(body('Outlook_calendar'))?['id']");
  assert.strictEqual(actions.O2G_Get_source_events.inputs.parameters.$top, 256);
  // value が無い応答を空扱いにしない(コピー済みの一括削除を防ぐ)
  assert.strictEqual(actions.O2G_Own_source_events.inputs.from, "@outputs('O2G_Get_source_events')['body']['value']");
  assert.match(actions.O2G_Own_source_events.inputs.where, /not\(contains\(.*categories.*'GcalSync'\)\)/);
});

test('O2G: free and all-day events are kept, all-day as dates', function() {
  var actions = actionsOf();
  assert.doesNotMatch(actions.O2G_Own_source_events.inputs.where, /showAs|isAllDay/);
  var select = actions.O2G_Source_events.inputs.select;
  assert.deepStrictEqual(Object.keys(select).sort(), ['description', 'end', 'isAllDay', 'start', 'subject']);
  assert.match(select.start, /isAllDay.*'yyyy-MM-dd'\).*'yyyy-MM-ddTHH:mm:ssZ'\)/);
  assert.match(select.end, /isAllDay.*'yyyy-MM-dd'\).*'yyyy-MM-ddTHH:mm:ssZ'\)/);
});

/** O2G_Source_events.description の式を、使っている関数だけ JS で再現して評価する */
function evalDescription(event) {
  var expr = actionsOf().O2G_Source_events.inputs.select.description.replace(/^@/, '');
  var js = expr.replace(/\bif\(/g, 'iff(').replace(/\bor\(/g, 'or_(').replace(/\band\(/g, 'and_(').replace(/\?\[/g, '[');
  var fns = {
    coalesce: function() { return Array.prototype.slice.call(arguments).find(function(x) { return x != null; }); },
    contains: function(s, x) { return s.indexOf(x) !== -1; },
    first: function(a) { return a[0]; },
    last: function(a) { return a[a.length - 1]; },
    split: function(s, d) { return s.split(d); },
    // 実環境と同じく、範囲外の指定はエラーにする(式が範囲内に収まっていることを確かめる)
    substring: function(s, i, n) {
      if (i < 0 || i > s.length || (n != null && (n < 0 || i + n > s.length))) throw new Error('substring out of range');
      return n == null ? s.substring(i) : s.substr(i, n);
    },
    add: function(a, b) { return a + b; },
    // Logic Apps の indexOf は大文字小文字を区別しない
    indexOf: function(s, x) { return s.toLowerCase().indexOf(x.toLowerCase()); },
    toLower: function(s) { return s.toLowerCase(); },
    max: Math.max,
    min: Math.min,
    less: function(a, b) { return a < b; },
    greaterOrEquals: function(a, b) { return a >= b; },
    and_: function(a, b) { return a && b; },
    trim: function(s) { return s.trim(); },
    empty: function(s) { return !s; },
    concat: function() { return Array.prototype.join.call(arguments, ''); },
    iff: function(c, a, b) { return c ? a : b; },
    equals: function(a, b) { return a === b; },
    or_: function(a, b) { return a || b; },
    greater: function(a, b) { return a > b; },
    length: function(s) { return s.length; },
    decodeUriComponent: decodeURIComponent,
  };
  var names = Object.keys(fns);
  var fn = Function.apply(null, names.concat(['item', 'return ' + js]));
  return fn.apply(null, names.map(function(n) { return fns[n]; }).concat([function() { return event; }]));
}

test('O2G: the Outlook body is copied into the Google description', function() {
  // HTML はヘッダ(style 等)を捨てて <body> の中身だけを使う
  assert.strictEqual(
    evalDescription({ isHtml: true, body: '<html><head><style>p{}</style></head><body lang="ja"><p>議題</p></body></html>' }),
    '<br><br><p>議題</p>'
  );
  assert.strictEqual(evalDescription({ isHtml: false, body: 'line1\nline2' }), '\n\nline1\nline2');
  assert.strictEqual(evalDescription({ isHtml: true, body: '<html><body>  </body></html>' }), '');
  assert.strictEqual(evalDescription({}), '');
  // Google の説明欄の上限を超えないよう本文は 7000 文字で切る
  assert.strictEqual(evalDescription({ isHtml: false, body: 'x'.repeat(9000) }).length, 7002);
  assert.strictEqual(evalDescription({ isHtml: false, body: 'short' }), '\n\nshort');
  // タグは大文字でもよく、最初の <body> から </body> までを使う
  assert.strictEqual(evalDescription({ isHtml: true, body: '<HTML><HEAD></HEAD><BODY>a <body> b</BODY></HTML>' }), '<br><br>a <body> b');
  // <body> が無い HTML や閉じタグが無い HTML でも失敗しない
  assert.strictEqual(evalDescription({ isHtml: true, body: '<p>x</p>' }), '<br><br><p>x</p>');
  assert.strictEqual(evalDescription({ isHtml: true, body: '<body class=a>x' }), '<br><br>x');
  // プレーンテキスト中の <body> は本文の一部として扱う
  assert.strictEqual(evalDescription({ isHtml: false, body: 'see <body> tag' }), '\n\nsee <body> tag');
});

test('O2G: if creating with the body fails, the event is created without it', function() {
  var actions = actionsOf().O2G_Create_new.actions;
  var fallback = actions.O2G_Create_event_without_body;
  assert.deepStrictEqual(fallback.runAfter, { O2G_Create_event: ['Failed'] });
  assert.ok(fallback.inputs.parameters['newEvent/description'].startsWith(MARKER));
  assert.doesNotMatch(fallback.inputs.parameters['newEvent/description'], /description'\]/);
  var main = actions.O2G_Create_event.inputs.parameters;
  Object.keys(main).forEach(function(k) {
    if (k !== 'newEvent/description') assert.deepStrictEqual(fallback.inputs.parameters[k], main[k], k);
  });
});

test('O2G: writes only to the target Google calendar', function() {
  var all = collectActions(actionsOf(), {});
  ['O2G_Get_target_events', 'O2G_Delete_event', 'O2G_Create_event', 'O2G_Create_event_without_body'].forEach(function(name) {
    assert.strictEqual(all[name].inputs.host.apiId, GOOGLE_API, name);
    assert.strictEqual(all[name].inputs.parameters.calendarId, TARGET_ID, name);
  });
  assert.strictEqual(all.O2G_Delete_event.inputs.host.operationId, 'DeleteEvent');
  assert.strictEqual(all.O2G_Create_event.inputs.host.operationId, 'CreateEvent');
  // Google に書き込むのは O2G のこの 3 つだけ
  var writers = Object.keys(all).filter(function(n) {
    var host = all[n].inputs && all[n].inputs.host;
    return host && host.apiId === GOOGLE_API && host.operationId !== 'ListEvents';
  });
  assert.deepStrictEqual(writers.sort(), ['O2G_Create_event', 'O2G_Create_event_without_body', 'O2G_Delete_event']);
});

test('O2G: deletion only targets events the flow created', function() {
  var actions = actionsOf();
  assert.ok(actions.O2G_Target_events.inputs.where.includes("contains(coalesce(item()?['description'], ''), '" + MARKER + "')"));
  assert.strictEqual(actions.O2G_Target_events.inputs.from, "@body('O2G_Get_target_events')['items']");
  assert.strictEqual(actions.O2G_To_delete.inputs.from, "@body('O2G_Target_events')");
  assert.strictEqual(actions.O2G_Delete_stale.foreach, "@body('O2G_To_delete')");
  var params = actions.O2G_Create_new.actions.O2G_Create_event.inputs.parameters;
  // 目印は説明欄の先頭に固定し、その後ろに Outlook の本文を続ける
  assert.ok(params['newEvent/description'].startsWith("@concat('" + MARKER));
  assert.ok(params['newEvent/description'].includes("items('O2G_Create_new')?['description']"));
  assert.strictEqual(params['newEvent/summary'], "@items('O2G_Create_new')?['subject']");
  assert.strictEqual(params['newEvent/isAllDay'], "@items('O2G_Create_new')?['isAllDay']");
});

test('O2G: source and target are compared with the same key', function() {
  var actions = actionsOf();
  var sourceKey = actions.O2G_Source_keys.inputs.select.replace(/^@/, '');
  var targetKey = actions.O2G_Target_keys.inputs.select.replace(/^@/, '');
  assert.strictEqual(targetKey, sourceKey.replace("item()?['subject']", "item()?['summary']"));
  assert.strictEqual(actions.O2G_To_delete.inputs.where, "@not(contains(body('O2G_Source_keys'), " + targetKey + '))');
  assert.strictEqual(actions.O2G_To_create.inputs.where, "@not(contains(body('O2G_Target_keys'), " + sourceKey + '))');
  assert.strictEqual(actions.O2G_To_create.inputs.from, "@body('O2G_Source_events')");
});

// ---- パッケージと引数 ----

test('package contains the five files of a legacy flow package', function() {
  var names = pkg.buildPackageEntries(OPTS).map(function(e) { return e.name; });
  assert.deepStrictEqual(names, [
    FLOW_DIR + 'apisMap.json',
    FLOW_DIR + 'connectionsMap.json',
    FLOW_DIR + 'definition.json',
    'Microsoft.Flow/flows/manifest.json',
    'manifest.json',
  ]);
});

test('manifest resources match the keys used by the flow maps', function() {
  var entries = {};
  pkg.buildPackageEntries(OPTS).forEach(function(e) { entries[e.name] = JSON.parse(e.data); });
  var resources = entries['manifest.json'].resources;
  ['shared_office365', 'shared_googlecalendar'].forEach(function(api) {
    assert.ok(resources[entries[FLOW_DIR + 'apisMap.json'][api]], api);
    assert.ok(resources[entries[FLOW_DIR + 'connectionsMap.json'][api]], api);
    assert.ok(entries[FLOW_DIR + 'definition.json'].properties.connectionReferences[api], api);
  });
  var flowKey = entries['Microsoft.Flow/flows/manifest.json'].flowAssets.assetPaths[0];
  assert.strictEqual(resources[flowKey].suggestedCreationType, 'New');
  assert.strictEqual(entries['manifest.json'].details.displayName, 'Google Outlook Calendar Sync');
});

test('Outlook calendar name is embedded, defaults to Calendar, and no placeholder remains', function() {
  assert.strictEqual(actionsOf().Outlook_calendar.inputs.where, "@equals(item()?['name'], 'Calendar')");
  var definition = builtDefinition({ outlook: '予定表' });
  assert.strictEqual(definition.properties.definition.actions.Outlook_calendar.inputs.where, "@equals(item()?['name'], '予定表')");
  assert.ok(!/__[A-Z_]+__/.test(JSON.stringify(definition)));
});

test('quotes in calendar names are escaped for expressions and JSON', function() {
  var where = actionsOf({ outlook: 'Ryo\'s "Busy"' }).Outlook_calendar.inputs.where;
  assert.strictEqual(where, '@equals(item()?[\'name\'], \'Ryo\'\'s "Busy"\')');
});

test('both Google calendars are required, must look like ids, and must differ', function() {
  assert.throws(function() { pkg.buildPackageEntries({ googleTarget: TARGET_ID }); }, /--google-source/);
  assert.throws(function() { pkg.buildPackageEntries({ googleSource: SOURCE_ID }); }, /--google-target/);
  assert.throws(function() { pkg.buildPackageEntries({ googleSource: 'Busy Block', googleTarget: TARGET_ID }); }, /Google カレンダーの ID/);
  assert.throws(function() { pkg.buildPackageEntries({ googleSource: SOURCE_ID, googleTarget: "x'@group.calendar.google.com" }); }, /Google カレンダーの ID/);
  assert.throws(function() { pkg.buildPackageEntries({ googleSource: SOURCE_ID, googleTarget: SOURCE_ID }); }, /別のカレンダー/);
  assert.doesNotThrow(function() { pkg.buildPackageEntries({ googleSource: 'someone@gmail.com', googleTarget: TARGET_ID }); });
});

test('parseArgs maps flags and rejects unknown flags and missing values', function() {
  assert.deepStrictEqual(
    pkg.parseArgs(['--google-source', 'A', '--google-target', 'B', '--outlook', 'C', '--out', 'D']),
    { googleSource: 'A', googleTarget: 'B', outlook: 'C', out: 'D' }
  );
  assert.throws(function() { pkg.parseArgs(['--source', 'x']); }, /不明な引数/);
  assert.throws(function() { pkg.parseArgs(['--google-source']); }, /値がありません/);
});

test('CLI exits non-zero without calendars and writes a zip with them', function() {
  var failed = childProcess.spawnSync(process.execPath, [SCRIPT, '--google-source', SOURCE_ID]);
  assert.strictEqual(failed.status, 1);

  var out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flowpkg-')), 'nested', 'flow.zip');
  var ok = childProcess.spawnSync(process.execPath, [SCRIPT, '--google-source', SOURCE_ID, '--google-target', TARGET_ID, '--out', out]);
  assert.strictEqual(ok.status, 0, String(ok.stderr));
  assert.strictEqual(Object.keys(readZip(fs.readFileSync(out))).length, 5);
  assert.strictEqual(path.basename(pkg.DEFAULT_OUT), 'calendar-sync.zip');
});

test('repo template carries no calendar ids or email addresses', function() {
  var raw = fs.readFileSync(pkg.TEMPLATE_PATH, 'utf8');
  assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(raw));
  assert.ok(!/AAMk[A-Za-z0-9_-]{20,}/.test(raw));
});

test('package carries no environment-specific identifiers', function() {
  // 渡したカレンダーIDは zip に入ってよい(生成物はリポに置かない)。それ以外の固有値が無いことを見る
  var text = pkg.buildPackageEntries(OPTS)
    .map(function(e) { return e.data; })
    .join('\n')
    .split(SOURCE_ID).join('')
    .split(TARGET_ID).join('');
  // パッケージ内の相互参照用に固定しているダミーキーだけを許可する
  var allowed = [
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000003',
    '00000000-0000-0000-0000-000000000004',
    '00000000-0000-0000-0000-000000000005',
  ];
  var guids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
  guids.forEach(function(g) {
    assert.ok(allowed.indexOf(g.toLowerCase()) !== -1, 'unexpected GUID ' + g);
  });
  assert.ok(!/tenantId|"creator":\s*\{/.test(text), 'tenant or creator metadata present');
  assert.ok(!/AAMk[A-Za-z0-9_-]{20,}/.test(text), 'Exchange item/calendar id present');
  assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), 'email address present');
});
