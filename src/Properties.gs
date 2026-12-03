/**
 * スクリプトプロパティの設定
 *
 * 秘密の値（Graph のクライアントシークレットなど）はコードに書かず、
 * ローカルの scripts/set-props.js から Apps Script API（scripts.run）経由で
 * setScriptProperties を呼んで入れる。手で入れる場合は
 * GAS エディタの「プロジェクトの設定 → スクリプト プロパティ」を使う。
 */

/** setScriptProperties で書き込みを許可するキー */
var GRAPH_PROPERTY_KEYS = ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET'];

/**
 * 書き込む内容を検証し、キー名の一覧を返す。
 * エラーメッセージにはキー名だけを含め、値は含めない。
 * @param {Object} props キーと値のオブジェクト
 * @param {string[]} allowedKeys 許可するキー
 * @return {string[]} 書き込むキー
 */
function validatePropsPayload_(props, allowedKeys) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    throw new Error('props must be an object of key/value strings');
  }
  var keys = Object.keys(props);
  if (keys.length === 0) {
    throw new Error('props must not be empty');
  }
  keys.forEach(function(key) {
    if (allowedKeys.indexOf(key) === -1) {
      throw new Error('key is not allowed: ' + key);
    }
    if (typeof props[key] !== 'string' || props[key].length === 0) {
      throw new Error('value must be a non-empty string: ' + key);
    }
  });
  return keys;
}

/**
 * 許可されたキーだけをスクリプトプロパティに書き込む。他のキーは消さない。
 * Apps Script API の scripts.run から呼ぶため、名前は _ で終わらせない。
 * @param {Object} props キーと値のオブジェクト
 * @return {{keys: string[]}} 書き込んだキー名（値は返さない）
 */
function setScriptProperties(props) {
  var keys = validatePropsPayload_(props, GRAPH_PROPERTY_KEYS);
  var values = {};
  keys.forEach(function(key) { values[key] = props[key]; });
  PropertiesService.getScriptProperties().setProperties(values, false);
  return { keys: keys };
}
