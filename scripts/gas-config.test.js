var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var vm = require('vm');
var childProcess = require('child_process');

var ROOT = path.join(__dirname, '..');
var INJECT_SCRIPT = path.join(__dirname, 'inject-sync-pairs.js');

/** .gs ファイルを評価し、トップレベルの関数を持つコンテキストを返す */
function loadGas(files) {
  var context = vm.createContext({});
  files.forEach(function(file) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  });
  return context;
}

/** vm 内で作られた値を、このレルムの値として比較できるようにする */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 一時ディレクトリで inject-sync-pairs.js を実行し、生成された Config.gs のパスを返す */
function inject(pairs) {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inject-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.copyFileSync(path.join(ROOT, 'src', 'Config.gs'), path.join(dir, 'src', 'Config.gs'));
  var run = childProcess.spawnSync(process.execPath, [INJECT_SCRIPT], {
    cwd: dir,
    env: Object.assign({}, process.env, { SYNC_PAIRS_JSON: JSON.stringify(pairs) }),
  });
  assert.strictEqual(run.status, 0, String(run.stderr));
  return path.join(dir, 'src', 'Config.gs');
}

var utils = loadGas([path.join(ROOT, 'src', 'Utils.gs')]);

var events = loadGas([path.join(ROOT, 'src', 'Events.gs')]);
var HOUR = 60 * 60 * 1000;

test('shouldShowAsBusy turns long events free', function() {
  assert.strictEqual(events.shouldShowAsBusy(true, 115 * HOUR, 24), false);
  assert.strictEqual(events.shouldShowAsBusy(true, 25 * HOUR, 24), false);
  assert.strictEqual(events.shouldShowAsBusy(true, 24 * HOUR, 24), true);
  assert.strictEqual(events.shouldShowAsBusy(true, 23 * HOUR, 24), true);
});

test('shouldShowAsBusy keeps existing behaviour when disabled or not busy', function() {
  assert.strictEqual(events.shouldShowAsBusy(true, 115 * HOUR, 0), true);
  assert.strictEqual(events.shouldShowAsBusy(true, 115 * HOUR, undefined), true);
  assert.strictEqual(events.shouldShowAsBusy(true, null, 24), true);
  assert.strictEqual(events.shouldShowAsBusy(false, 1 * HOUR, 24), false);
  assert.strictEqual(events.shouldShowAsBusy(null, 115 * HOUR, 24), null);
  assert.strictEqual(events.shouldShowAsBusy(undefined, 115 * HOUR, 24), null);
});

test('getEventDurationMs measures timed and all-day events', function() {
  var timed = {
    isAllDayEvent: function() { return false; },
    getStartTime: function() { return new Date('2026-10-12T15:00:00+09:00'); },
    getEndTime: function() { return new Date('2026-10-17T10:00:00+09:00'); },
  };
  var allDay = {
    isAllDayEvent: function() { return true; },
    getAllDayStartDate: function() { return new Date('2026-10-12T00:00:00+09:00'); },
    getAllDayEndDate: function() { return new Date('2026-10-13T00:00:00+09:00'); },
  };
  assert.strictEqual(events.getEventDurationMs(timed), 115 * HOUR);
  assert.strictEqual(events.getEventDurationMs(allDay), 24 * HOUR);
  // 1日だけの終日予定は既定の24時間では busy のまま、2日以上なら free
  assert.strictEqual(events.shouldShowAsBusy(true, events.getEventDurationMs(allDay), 24), true);
  var dstDay = {
    isAllDayEvent: function() { return true; },
    getAllDayStartDate: function() { return new Date(0); },
    getAllDayEndDate: function() { return new Date(25 * HOUR); },
  };
  assert.strictEqual(events.getEventDurationMs(dstDay), 24 * HOUR);
  assert.strictEqual(events.getEventDurationMs(null), null);
});

test('default config frees events longer than 24 hours', function() {
  var config = loadGas([path.join(ROOT, 'src', 'Config.gs')]).getCommonConfig();
  assert.strictEqual(config.FREE_IF_LONGER_THAN_HOURS, 24);
});

test('isExcludedTitle matches whole titles only', function() {
  assert.strictEqual(utils.isExcludedTitle('予定あり', ['予定あり']), true);
  assert.strictEqual(utils.isExcludedTitle('午後予定ありのため不在', ['予定あり']), false);
  assert.strictEqual(utils.isExcludedTitle('定例', ['予定あり', '定例']), true);
});

test('isExcludedTitle ignores surrounding whitespace', function() {
  assert.strictEqual(utils.isExcludedTitle('  予定あり ', ['予定あり']), true);
  assert.strictEqual(utils.isExcludedTitle('予定あり', [' 予定あり ']), true);
});

test('isExcludedTitle excludes nothing when the list is missing or empty', function() {
  assert.strictEqual(utils.isExcludedTitle('予定あり', undefined), false);
  assert.strictEqual(utils.isExcludedTitle('予定あり', []), false);
  assert.strictEqual(utils.isExcludedTitle('予定あり', '予定あり'), false);
  assert.strictEqual(utils.isExcludedTitle(null, ['予定あり']), false);
});

test('isExcludedTitle ignores empty and non-string entries', function() {
  assert.strictEqual(utils.isExcludedTitle('', ['']), false);
  assert.strictEqual(utils.isExcludedTitle('  ', [' ']), false);
  assert.strictEqual(utils.isExcludedTitle('null', [null]), false);
  assert.strictEqual(utils.isExcludedTitle('1', [1]), false);
});

/** カレンダーとイベントの最小モックを作り、Utils.gs を評価したコンテキストを返す */
function loadUtilsWithCalendars(pairs, calendars) {
  var logs = [];
  var context = vm.createContext({
    SYNC_TAG_KEY: 'gcalPrivacySync.syncTag',
    Logger: { log: function(m) { logs.push(String(m)); } },
    CalendarApp: {
      getCalendarById: function(id) {
        var cal = calendars[id];
        if (!cal) return null;
        return {
          getId: function() { return cal.id; },
          getName: function() { return cal.id; },
          getEvents: function() { return cal.events; },
        };
      },
    },
    getCommonConfig: function() { return { SYNC_TAG: '[CalendarSync]', DAYS_BEFORE: 7, DAYS_AFTER: 30 }; },
    getSyncPairs: function() { return pairs; },
    getOrganizerRoutingDestinationIds: function(pair) {
      var ids = {};
      ids[pair.destCalendarId] = true;
      (pair.organizerDestinations || []).forEach(function(r) { ids[r.destCalendarId] = true; });
      return ids;
    },
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'Utils.gs'), 'utf8'), context);
  context.logs = logs;
  return context;
}

function fakeEvent(title, tag) {
  var event = {
    deleted: false,
    getTag: function() { return tag; },
    getTitle: function() { return title; },
    getStartTime: function() { return '2026-10-05T10:00'; },
    deleteEvent: function() { event.deleted = true; },
  };
  return event;
}

function orphanScenario() {
  var events = {
    manual: fakeEvent('手入力', null),
    kept: fakeEvent('現役ソースのコピー', '[CalendarSync][kept@example.com]'),
    otherPair: fakeEvent('別ペアのコピー', '[CalendarSync][other@example.com]'),
    orphan: fakeEvent('外したソースのコピー', '[CalendarSync][removed@example.com]'),
    routed: fakeEvent('主催者ルートのコピー', '[CalendarSync][kept@example.com]'),
    routedOrphan: fakeEvent('ルート先の孤児', '[CalendarSync][removed@example.com]'),
  };
  var shared = { id: 'me@example.com', events: [events.manual, events.kept, events.otherPair, events.orphan] };
  var calendars = {
    primary: shared,
    'me@example.com': shared,
    'routed@example.com': { id: 'routed@example.com', events: [events.routed, events.routedOrphan] },
  };
  var pairs = [
    { sourceCalendarId: 'kept@example.com', destCalendarId: 'primary', organizerDestinations: [{ destCalendarId: 'routed@example.com' }] },
    { sourceCalendarId: 'other@example.com', destCalendarId: 'me@example.com' },
  ];
  return { events: events, context: loadUtilsWithCalendars(pairs, calendars) };
}

test('clearOrphanedSyncedEvents deletes only copies whose source is no longer configured', function() {
  var s = orphanScenario();
  s.context.clearOrphanedSyncedEvents();

  assert.strictEqual(s.events.orphan.deleted, true);
  assert.strictEqual(s.events.routedOrphan.deleted, true);
  assert.strictEqual(s.events.manual.deleted, false);
  assert.strictEqual(s.events.kept.deleted, false);
  assert.strictEqual(s.events.routed.deleted, false);
  // 同じカレンダーを 'primary' とメールアドレスの両方で指定しても、互いのコピーを消さない
  assert.strictEqual(s.events.otherPair.deleted, false);
});

test('previewOrphanedSyncedEvents reports targets without deleting', function() {
  var s = orphanScenario();
  s.context.previewOrphanedSyncedEvents();

  Object.keys(s.events).forEach(function(name) {
    assert.strictEqual(s.events[name].deleted, false, name);
  });
  var reported = s.context.logs.filter(function(l) { return l.indexOf('[削除対象]') === 0; });
  assert.strictEqual(reported.length, 2);
});

test('isOrphanedSyncTag flags only copies from sources no longer configured for the destination', function() {
  var allowed = { '[CalendarSync][kept@example.com]': true };
  assert.strictEqual(utils.isOrphanedSyncTag('[CalendarSync][kept@example.com]', allowed, '[CalendarSync]'), false);
  assert.strictEqual(utils.isOrphanedSyncTag('[CalendarSync][removed@example.com]', allowed, '[CalendarSync]'), true);
});

test('isOrphanedSyncTag never flags events this script did not create', function() {
  var allowed = { '[CalendarSync][kept@example.com]': true };
  assert.strictEqual(utils.isOrphanedSyncTag(null, allowed, '[CalendarSync]'), false);
  assert.strictEqual(utils.isOrphanedSyncTag(undefined, allowed, '[CalendarSync]'), false);
  assert.strictEqual(utils.isOrphanedSyncTag('', allowed, '[CalendarSync]'), false);
  assert.strictEqual(utils.isOrphanedSyncTag('[OtherTool][x]', allowed, '[CalendarSync]'), false);
});

test('getSyncPairs carries excludeTitles to every expanded destination', function() {
  var configPath = inject([
    {
      name: 'outlook',
      sourceCalendarId: 'outlook@import.calendar.google.com',
      eventTitle: '',
      excludeTitles: ['予定あり', "it's \"busy\""],
      destinations: [{ calendarId: 'a@group.calendar.google.com' }, { calendarId: 'b@group.calendar.google.com' }],
    },
    {
      name: 'plain',
      sourceCalendarId: 'plain@example.com',
      destinations: [{ calendarId: 'a@group.calendar.google.com' }],
    },
  ]);
  var pairs = plain(loadGas([configPath]).getSyncPairs());

  assert.strictEqual(pairs.length, 3);
  assert.deepStrictEqual(pairs[0].excludeTitles, ['予定あり', "it's \"busy\""]);
  assert.deepStrictEqual(pairs[1].excludeTitles, ['予定あり', "it's \"busy\""]);
  assert.strictEqual(pairs[2].excludeTitles, undefined);
});

test('injection omits excludeTitles when it is not set', function() {
  var configPath = inject([
    { name: 'plain', sourceCalendarId: 'plain@example.com', destinations: [{ calendarId: 'primary' }] },
    { name: 'empty', sourceCalendarId: 'empty@example.com', excludeTitles: [], destinations: [{ calendarId: 'primary' }] },
  ]);
  var raw = fs.readFileSync(configPath, 'utf8').match(/SYNC_PAIRS_START[\s\S]*SYNC_PAIRS_END/)[0];
  assert.ok(!raw.includes('excludeTitles'));
});

test('injection keeps existing destination fields', function() {
  var configPath = inject([
    {
      name: 'full',
      sourceCalendarId: 'src@example.com',
      eventTitle: '',
      eventColor: 11,
      excludeTitles: ['予定あり'],
      destinations: [
        { calendarId: 'a@group.calendar.google.com', descriptionMode: 'full' },
        { calendarId: 'b@group.calendar.google.com', eventTitle: '予定あり', showAsBusy: true },
      ],
    },
  ]);
  var pairs = plain(loadGas([configPath]).getSyncPairs());
  assert.strictEqual(pairs[0].descriptionMode, 'full');
  assert.strictEqual(pairs[0].eventTitle, '');
  assert.strictEqual(pairs[1].eventTitle, '予定あり');
  assert.strictEqual(pairs[1].showAsBusy, true);
  assert.strictEqual(pairs[1].eventColor, 11);
});

test('default config in the repo still expands without excludeTitles', function() {
  var pairs = plain(loadGas([path.join(ROOT, 'src', 'Config.gs')]).getSyncPairs());
  assert.ok(pairs.length > 0);
  pairs.forEach(function(pair) {
    assert.strictEqual(pair.excludeTitles, undefined);
  });
});

test('shouldSkipByAttendance skips declined and unresponded invites by default', function() {
  assert.strictEqual(utils.shouldSkipByAttendance(true, false, true, undefined), true);
  assert.strictEqual(utils.shouldSkipByAttendance(false, true, true, undefined), true);
  assert.strictEqual(utils.shouldSkipByAttendance(false, false, true, undefined), false);
});

test('shouldSkipByAttendance keeps unresponded invites only when includeUnresponded is true', function() {
  assert.strictEqual(utils.shouldSkipByAttendance(false, true, true, true), false);
  assert.strictEqual(utils.shouldSkipByAttendance(true, false, true, true), true);
  assert.strictEqual(utils.shouldSkipByAttendance(false, true, true, false), true);
  assert.strictEqual(utils.shouldSkipByAttendance(false, true, true, 'true'), true);
});

test('shouldSkipByAttendance copies everything when EXCLUDE_NOT_ATTENDING is off', function() {
  assert.strictEqual(utils.shouldSkipByAttendance(true, false, false, undefined), false);
  assert.strictEqual(utils.shouldSkipByAttendance(false, true, false, undefined), false);
});

test('includeUnresponded survives injection and expansion per destination', function() {
  var configPath = inject([
    {
      name: 'gd',
      sourceCalendarId: 'src@example.com',
      eventTitle: '予定あり',
      destinations: [
        { calendarId: 'all@group.calendar.google.com' },
        { calendarId: 'share@group.calendar.google.com', showAsBusy: true, includeUnresponded: true },
      ],
    },
  ]);
  var pairs = plain(loadGas([configPath]).getSyncPairs());
  assert.strictEqual(pairs[0].includeUnresponded, undefined);
  assert.strictEqual(pairs[1].includeUnresponded, true);
  assert.strictEqual(pairs[1].showAsBusy, true);
});
