#!/usr/bin/env node
/**
 * .env.local の値を、本番 GAS のスクリプトプロパティに入れる。
 *
 *   npm run set-props                # .env.local を使う
 *   npm run set-props -- --dry-run   # 送るキー名だけ表示して終了
 *   npm run set-props -- --env path/to/file --script-id <id>
 *
 * gws の Apps Script API（scripts.run, devMode: true）で src/Properties.gs の
 * setScriptProperties を呼ぶ。許可されたキー（GRAPH_PROPERTY_KEYS）以外は送らない。
 * 値は画面に出さない。スクリプト ID は --script-id、環境変数 GAS_SCRIPT_ID、
 * .clasp.json の順に探す。
 */
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var childProcess = require('child_process');

var ROOT = path.join(__dirname, '..');

/** src/Properties.gs から許可キーを読む（GAS 側と同じ一覧を使うため） */
function loadAllowedKeys() {
  var context = vm.createContext({});
  var file = path.join(ROOT, 'src', 'Properties.gs');
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return Array.prototype.slice.call(context.GRAPH_PROPERTY_KEYS);
}

/** KEY=VALUE 形式のテキストを読む。空行と # で始まる行は無視し、値を囲む引用符は外す */
function parseEnv(text) {
  var result = {};
  text.split(/\r?\n/).forEach(function(line) {
    var trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === '#') return;
    var idx = trimmed.indexOf('=');
    if (idx <= 0) return;
    var key = trimmed.slice(0, idx).trim();
    var value = trimmed.slice(idx + 1).trim();
    var quoted = value.match(/^(["'])(.*)\1$/);
    if (quoted) value = quoted[2];
    result[key] = value;
  });
  return result;
}

/** 許可キーのうち、値が入っているものだけを取り出す。1 つもなければエラー */
function pickAllowed(env, allowedKeys) {
  var props = {};
  allowedKeys.forEach(function(key) {
    if (typeof env[key] === 'string' && env[key].length > 0) props[key] = env[key];
  });
  if (Object.keys(props).length === 0) {
    throw new Error('no allowed keys found (' + allowedKeys.join(', ') + ')');
  }
  return props;
}

/** gws に渡す引数を作る（シェルを通さず execFileSync に渡す） */
function buildRunArgs(scriptId, props) {
  if (typeof scriptId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(scriptId)) {
    throw new Error('script ID is missing or invalid');
  }
  return [
    'script', 'scripts', 'run',
    '--params', JSON.stringify({ scriptId: scriptId }),
    '--json', JSON.stringify({ function: 'setScriptProperties', parameters: [props], devMode: true }),
  ];
}

/** scripts.run の応答から、書き込んだキー名を取り出す。失敗ならエラー */
function readRunResult(stdout) {
  var json;
  try {
    json = JSON.parse(stdout);
  } catch (_e) {
    throw new Error('gws returned non-JSON output');
  }
  if (json.error) {
    var details = (json.error.details || []).map(function(d) { return d.errorMessage; }).filter(Boolean);
    throw new Error('scripts.run failed: ' + (json.error.message || 'unknown') +
      (details.length ? ' / ' + details.join(' / ') : ''));
  }
  var result = json.response && json.response.result;
  if (!result || !Array.isArray(result.keys)) {
    throw new Error('unexpected scripts.run response');
  }
  return result.keys;
}

/** text の中の秘密の値を伏せる */
function redact(text, secrets) {
  return secrets.reduce(function(out, secret) {
    return secret ? out.split(secret).join('***') : out;
  }, String(text || ''));
}

/**
 * gws を実行して stdout を返す。
 * 失敗時の Error.message には引数（＝秘密の値）が入るので使わず、
 * 終了コードと、値を伏せた stderr だけでエラーを作り直す。
 */
function runGws(args, secrets, exec) {
  exec = exec || childProcess.execFileSync;
  try {
    return exec('gws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    var stdout = redact(e.stdout, secrets).trim();
    var stderr = redact(e.stderr, secrets).trim();
    throw new Error('gws failed (exit ' + (e.status == null ? '?' : e.status) + ')' +
      (stderr ? ': ' + stderr.slice(0, 1000) : '') +
      (stdout ? ' / ' + stdout.slice(0, 1000) : ''));
  }
}

function parseArgs(argv) {
  var opts = { env: path.join(ROOT, '.env.local'), scriptId: null, dryRun: false };
  for (var i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') opts.dryRun = true;
    else if (argv[i] === '--env') opts.env = argv[++i];
    else if (argv[i] === '--script-id') opts.scriptId = argv[++i];
    else throw new Error('unknown option: ' + argv[i]);
  }
  return opts;
}

function resolveScriptId(opts) {
  if (opts.scriptId) return opts.scriptId;
  if (process.env.GAS_SCRIPT_ID) return process.env.GAS_SCRIPT_ID;
  var claspPath = path.join(ROOT, '.clasp.json');
  if (fs.existsSync(claspPath)) return JSON.parse(fs.readFileSync(claspPath, 'utf8')).scriptId;
  return null;
}

function main() {
  var opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.env)) {
    throw new Error(opts.env + ' not found. Copy .env.local.example and fill it in.');
  }
  var props = pickAllowed(parseEnv(fs.readFileSync(opts.env, 'utf8')), loadAllowedKeys());
  console.log('keys: ' + Object.keys(props).join(', '));
  if (opts.dryRun) {
    console.log('dry run: nothing was sent');
    return;
  }
  var args = buildRunArgs(resolveScriptId(opts), props);
  var secrets = Object.keys(props).map(function(key) { return props[key]; });
  var keys;
  try {
    keys = readRunResult(runGws(args, secrets));
  } catch (e) {
    throw new Error(redact(e.message, secrets));
  }
  console.log('set: ' + keys.join(', '));
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('Error: ' + e.message);
    process.exit(1);
  }
}

module.exports = { loadAllowedKeys: loadAllowedKeys, parseEnv: parseEnv, pickAllowed: pickAllowed,
  buildRunArgs: buildRunArgs, readRunResult: readRunResult, parseArgs: parseArgs,
  redact: redact, runGws: runGws };
