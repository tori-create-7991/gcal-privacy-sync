var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var childProcess = require('child_process');

var pkg = require('./build-flow-package.js');

var SCRIPT = path.join(__dirname, 'build-flow-package.js');
var FLOW_DIR = 'Microsoft.Flow/flows/00000000-0000-0000-0000-000000000001/';
var TARGET_ID = 'example@group.calendar.google.com';
var FLOW = pkg.FLOWS['outlook-to-google'];
var MARKER = '[OutlookSync]';

function builtDefinition(options) {
  var entries = pkg.buildPackageEntries(Object.assign({ flow: 'outlook-to-google', target: TARGET_ID }, options));
  var entry = entries.filter(function(e) { return e.name === FLOW_DIR + 'definition.json'; })[0];
  return JSON.parse(entry.data);
}

function actionsOf(options) {
  return builtDefinition(options).properties.definition.actions;
}

function collectActions(actions, into) {
  Object.keys(actions).forEach(function(name) {
    into[name] = actions[name];
    if (actions[name].actions) collectActions(actions[name].actions, into);
  });
  return into;
}

test('template keeps both placeholders', function() {
  var raw = fs.readFileSync(FLOW.template, 'utf8');
  assert.ok(raw.includes('__SOURCE_CALENDAR_NAME__'));
  assert.ok(raw.includes('__TARGET_CALENDAR_ID__'));
});

test('every runAfter and expression points to an existing action', function() {
  var template = JSON.parse(fs.readFileSync(FLOW.template, 'utf8'));
  var all = collectActions(template.properties.definition.actions, {});
  Object.keys(all).forEach(function(name) {
    Object.keys(all[name].runAfter).forEach(function(dep) {
      assert.ok(all[dep], name + ' runs after unknown action ' + dep);
    });
  });
  var refs = JSON.stringify(template).match(/(?:body|outputs|items)\('([^']+)'\)/g) || [];
  assert.ok(refs.length > 0);
  refs.forEach(function(ref) {
    var name = /\('([^']+)'\)/.exec(ref)[1];
    assert.ok(all[name], 'expression references unknown action ' + name);
  });
});

test('reads the named Outlook calendar and skips copies made by the Google to Outlook flow', function() {
  var actions = actionsOf({ source: '予定表' });
  assert.strictEqual(actions.Source_calendar.inputs.where, "@equals(item()?['name'], '予定表')");
  assert.strictEqual(actions.Get_source_events.inputs.host.operationId, 'GetEventsCalendarViewV3');
  assert.strictEqual(actions.Get_source_events.inputs.parameters.$top, 256);
  // value が無い応答を空扱いにしない(コピー済みの一括削除を防ぐ)
  assert.strictEqual(actions.Own_source_events.inputs.from, "@outputs('Get_source_events')['body']['value']");
  assert.match(actions.Own_source_events.inputs.where, /not\(contains\(.*categories.*'GcalSync'\)\)/);
});

test('Outlook calendar name defaults to Calendar and quotes are escaped', function() {
  assert.strictEqual(actionsOf({}).Source_calendar.inputs.where, "@equals(item()?['name'], 'Calendar')");
  assert.strictEqual(
    actionsOf({ source: "Ryo's" }).Source_calendar.inputs.where,
    "@equals(item()?['name'], 'Ryo''s')"
  );
});

test('free and all-day events are kept, all-day as dates', function() {
  var actions = actionsOf({});
  assert.doesNotMatch(actions.Own_source_events.inputs.where, /showAs|isAllDay/);
  var select = actions.Source_events.inputs.select;
  assert.deepStrictEqual(Object.keys(select).sort(), ['end', 'isAllDay', 'start', 'subject']);
  assert.match(select.start, /isAllDay.*'yyyy-MM-dd'\).*'yyyy-MM-ddTHH:mm:ssZ'\)/);
  assert.match(select.end, /isAllDay.*'yyyy-MM-dd'\).*'yyyy-MM-ddTHH:mm:ssZ'\)/);
});

test('writes only to the given Google calendar', function() {
  var all = collectActions(actionsOf({}), {});
  ['Get_target_events', 'Delete_event', 'Create_event'].forEach(function(name) {
    assert.strictEqual(all[name].inputs.host.apiId, '/providers/Microsoft.PowerApps/apis/shared_googlecalendar', name);
    assert.strictEqual(all[name].inputs.parameters.calendarId, TARGET_ID, name);
  });
  assert.strictEqual(all.Get_target_events.inputs.host.operationId, 'ListEvents');
  assert.strictEqual(all.Delete_event.inputs.host.operationId, 'DeleteEvent');
  assert.strictEqual(all.Create_event.inputs.host.operationId, 'CreateEvent');
});

test('deletion only targets events the flow created', function() {
  var actions = actionsOf({});
  assert.ok(actions.Target_events.inputs.where.includes("contains(coalesce(item()?['description'], ''), '" + MARKER + "')"));
  assert.strictEqual(actions.Target_events.inputs.from, "@body('Get_target_events')['items']");
  assert.strictEqual(actions.To_delete.inputs.from, "@body('Target_events')");
  assert.strictEqual(actions.Delete_stale.foreach, "@body('To_delete')");
  var params = actions.Create_new.actions.Create_event.inputs.parameters;
  assert.ok(params['item/description'].startsWith(MARKER));
  assert.strictEqual(params['item/summary'], "@items('Create_new')?['subject']");
  assert.strictEqual(params['item/isAllDay'], "@items('Create_new')?['isAllDay']");
});

test('source and target are compared with the same key', function() {
  var actions = actionsOf({});
  var sourceKey = actions.Source_keys.inputs.select.replace(/^@/, '');
  var targetKey = actions.Target_keys.inputs.select.replace(/^@/, '');
  assert.strictEqual(targetKey, sourceKey.replace("item()?['subject']", "item()?['summary']"));
  assert.match(sourceKey, /subject.*formatDateTime\(item\(\)\?\['start'\], 'yyyy-MM-ddTHH:mm'\).*formatDateTime\(item\(\)\?\['end'\], 'yyyy-MM-ddTHH:mm'\)/);
  assert.strictEqual(actions.To_delete.inputs.where, "@not(contains(body('Source_keys'), " + targetKey + '))');
  assert.strictEqual(actions.To_create.inputs.where, "@not(contains(body('Target_keys'), " + sourceKey + '))');
  assert.strictEqual(actions.To_create.inputs.from, "@body('Source_events')");
});

test('both sides are read over the same window, every 15 minutes, without overlap', function() {
  var definition = builtDefinition({}).properties.definition;
  var actions = definition.actions;
  assert.strictEqual(actions.Get_source_events.inputs.parameters.startDateTimeUtc, "@outputs('Window_start')");
  assert.strictEqual(actions.Get_source_events.inputs.parameters.endDateTimeUtc, "@outputs('Window_end')");
  assert.strictEqual(actions.Get_target_events.inputs.parameters.timeMin, "@outputs('Window_start')");
  assert.strictEqual(actions.Get_target_events.inputs.parameters.timeMax, "@outputs('Window_end')");
  assert.deepStrictEqual(definition.triggers.Recurrence.recurrence, { frequency: 'Minute', interval: 15 });
  assert.strictEqual(definition.triggers.Recurrence.runtimeConfiguration.concurrency.runs, 1);
});

test('target must be a Google calendar id and no placeholder remains', function() {
  assert.throws(function() { pkg.buildPackageEntries({ flow: 'outlook-to-google' }); }, /--target/);
  assert.throws(function() { pkg.buildPackageEntries({ flow: 'outlook-to-google', target: 'primary' }); }, /Google カレンダーの ID/);
  assert.ok(!/__[A-Z_]+__/.test(JSON.stringify(builtDefinition({}))));
});

test('unknown flow names are rejected', function() {
  assert.throws(function() { pkg.buildPackageEntries({ flow: 'nope', source: TARGET_ID }); }, /--flow/);
});

test('manifest describes the Outlook to Google flow', function() {
  var entries = {};
  pkg.buildPackageEntries({ flow: 'outlook-to-google', target: TARGET_ID }).forEach(function(e) {
    entries[e.name] = JSON.parse(e.data);
  });
  assert.strictEqual(entries['manifest.json'].details.displayName, 'Outlook to Google Sync');
  assert.match(entries['manifest.json'].details.description, /Outlook.*Google/);
});

test('repo template carries no calendar ids or email addresses', function() {
  var raw = fs.readFileSync(FLOW.template, 'utf8');
  assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(raw));
  assert.ok(!/AAMk[A-Za-z0-9_-]{20,}/.test(raw));
});

test('CLI writes the Outlook to Google zip to its own default path', function() {
  var out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flowpkg-')), 'o2g.zip');
  var ok = childProcess.spawnSync(process.execPath, [SCRIPT, '--flow', 'outlook-to-google', '--target', TARGET_ID, '--out', out]);
  assert.strictEqual(ok.status, 0, String(ok.stderr));
  assert.ok(fs.statSync(out).size > 0);
  assert.strictEqual(path.basename(FLOW.out), 'outlook-to-google-sync.zip');
  var failed = childProcess.spawnSync(process.execPath, [SCRIPT, '--flow', 'outlook-to-google']);
  assert.strictEqual(failed.status, 1);
});
