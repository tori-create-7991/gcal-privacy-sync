/**
 * Microsoft Graph（会社の Outlook カレンダー）への疎通確認
 *
 * 手順は README の「会社 Outlook カレンダー（Microsoft Graph）の疎通確認」を参照。
 * 1. スクリプトプロパティに GRAPH_TENANT_ID / GRAPH_CLIENT_ID / GRAPH_CLIENT_SECRET を入れる
 * 2. graphShowAuthUrl を実行し、ログの URL を開いて会社アカウントで同意する
 * 3. graphProbe を実行し、ログにカレンダー一覧と予定の件数が出ることを確認する
 *
 * ここでは読み取りしかしない。
 */

var GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';
var GRAPH_SCOPE = 'offline_access https://graph.microsoft.com/Calendars.ReadWrite';
var GRAPH_PROBE_DAYS = 7;

/**
 * テナント別の OAuth2 エンドポイントを返す
 * @param {string} tenantId
 * @return {{authorizationUrl: string, tokenUrl: string}}
 */
function buildGraphEndpoints_(tenantId) {
  if (typeof tenantId !== 'string' || !/^[A-Za-z0-9.-]+$/.test(tenantId)) {
    throw new Error('GRAPH_TENANT_ID must be a tenant ID or domain');
  }
  var base = 'https://login.microsoftonline.com/' + tenantId + '/oauth2/v2.0/';
  return { authorizationUrl: base + 'authorize', tokenUrl: base + 'token' };
}

/**
 * calendarView の URL を返す
 * @param {Date} start
 * @param {Date} end
 * @return {string}
 */
function buildCalendarViewUrl_(start, end) {
  var isDate = function(value) { return Object.prototype.toString.call(value) === '[object Date]'; };
  if (!isDate(start) || !isDate(end) || !(start.getTime() < end.getTime())) {
    throw new Error('start and end must be Dates with start < end');
  }
  var params = [
    ['startDateTime', start.toISOString()],
    ['endDateTime', end.toISOString()],
    ['$select', 'subject,start,end,showAs'],
    ['$top', '100'],
  ];
  return GRAPH_BASE_URL + '/me/calendarView?' + params.map(function(pair) {
    return encodeURIComponent(pair[0]) + '=' + encodeURIComponent(pair[1]);
  }).join('&');
}

/**
 * Graph の一覧レスポンスを、件数と名前だけに要約する（ID などは捨てる）
 * @param {Object} json
 * @return {{count: number, names: string[], hasMore: boolean}}
 */
function summarizeGraphResponse_(json) {
  if (!json || !Array.isArray(json.value)) {
    throw new Error('unexpected Graph response: value array is missing');
  }
  return {
    count: json.value.length,
    names: json.value.map(function(item) {
      return (item && (item.name || item.subject)) || '(no name)';
    }),
    hasMore: Boolean(json['@odata.nextLink']),
  };
}

/** OAuth2 ライブラリのサービスを作る */
function getGraphService_() {
  var props = PropertiesService.getScriptProperties();
  var tenantId = props.getProperty('GRAPH_TENANT_ID');
  var clientId = props.getProperty('GRAPH_CLIENT_ID');
  var clientSecret = props.getProperty('GRAPH_CLIENT_SECRET');
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Script Properties GRAPH_TENANT_ID / GRAPH_CLIENT_ID / GRAPH_CLIENT_SECRET are required');
  }
  var endpoints = buildGraphEndpoints_(tenantId);
  return OAuth2.createService('msgraph')
    .setAuthorizationBaseUrl(endpoints.authorizationUrl)
    .setTokenUrl(endpoints.tokenUrl)
    .setClientId(clientId)
    .setClientSecret(clientSecret)
    .setScope(GRAPH_SCOPE)
    .setCallbackFunction('graphAuthCallback')
    .setPropertyStore(PropertiesService.getUserProperties())
    .setLock(LockService.getUserLock());
}

/** 同意用の URL とリダイレクト URI をログに出す */
function graphShowAuthUrl() {
  var service = getGraphService_();
  Logger.log('リダイレクト URI（Entra のアプリ登録に設定）: ' + OAuth2.getRedirectUri());
  if (service.hasAccess()) {
    Logger.log('すでに認可済みです。やり直す場合は graphReset を実行してください。');
    return;
  }
  Logger.log('次の URL を開き、会社アカウントで同意してください:');
  Logger.log(service.getAuthorizationUrl());
}

/** OAuth2 のコールバック（Web アプリとしてデプロイしなくても動く） */
function graphAuthCallback(request) {
  var authorized = getGraphService_().handleCallback(request);
  return HtmlService.createHtmlOutput(
    authorized ? '認可しました。このタブは閉じて構いません。' : '認可されませんでした。'
  );
}

/**
 * Graph に GET し、JSON を返す
 * @param {Object} service OAuth2 サービス
 * @param {string} url
 * @return {Object}
 */
function graphGet_(service, url) {
  var response = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + service.getAccessToken() },
    muteHttpExceptions: true,
  });
  var code = response.getResponseCode();
  if (code !== 200) {
    throw new Error('Graph GET failed: HTTP ' + code + ' ' + response.getContentText().slice(0, 500));
  }
  return JSON.parse(response.getContentText());
}

/** 疎通確認: カレンダー一覧と、今日から 7 日分の予定件数をログに出す（読み取りのみ） */
function graphProbe() {
  var service = getGraphService_();
  if (!service.hasAccess()) {
    Logger.log('未認可です。先に graphShowAuthUrl を実行してください。' +
      (service.getLastError() ? ' 直前のエラー: ' + service.getLastError() : ''));
    return;
  }

  var calendars = summarizeGraphResponse_(
    graphGet_(service, GRAPH_BASE_URL + '/me/calendars?%24select=name&%24top=50')
  );
  Logger.log('カレンダー ' + calendars.count + ' 件' + (calendars.hasMore ? '（続きあり）' : '') +
    ': ' + calendars.names.join(', '));

  var start = new Date();
  var end = new Date(start.getTime() + GRAPH_PROBE_DAYS * 24 * 60 * 60 * 1000);
  var events = summarizeGraphResponse_(graphGet_(service, buildCalendarViewUrl_(start, end)));
  Logger.log('今後 ' + GRAPH_PROBE_DAYS + ' 日の予定 ' + events.count + ' 件' +
    (events.hasMore ? '（続きあり）' : ''));
}

/** 保存したトークンを消す（認可のやり直し用） */
function graphReset() {
  getGraphService_().reset();
  Logger.log('Graph のトークンを削除しました。');
}
