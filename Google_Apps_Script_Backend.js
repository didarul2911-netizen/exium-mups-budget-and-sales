/**
 * Google Apps Script Cloud Backend for Exium MUPS Budget and Sales
 * Stores persistent Admin configuration (App Title, Monthly MIO Award Criteria,
 * Excluded Holidays, and 2027 Monthly Budget Overrides) in a Google Sheet.
 *
 * Deploy as Web App -> Execute as: Me | Who has access: Anyone
 */

const ADMIN_HASH = "46e76c1f3600ed270ed92547b3b2993e236afa83d5cc626d3fa6c038fe2e9b38";
const CONFIG_SHEET_NAME = "Config";
const LOG_SHEET_NAME = "SyncLog";

function _getSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let cfg = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!cfg) {
    cfg = ss.insertSheet(CONFIG_SHEET_NAME);
    cfg.appendRow(["Key", "ValueJSON", "UpdatedAt"]);
    cfg.setFrozenRows(1);
  }
  let log = ss.getSheetByName(LOG_SHEET_NAME);
  if (!log) {
    log = ss.insertSheet(LOG_SHEET_NAME);
    log.appendRow(["Timestamp", "Action", "Summary"]);
    log.setFrozenRows(1);
  }
  return { cfg, log };
}

function _sha256Hex(str) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  return raw.map((b) => ("0" + ((b + 256) % 256).toString(16)).slice(-2)).join("");
}

function _verifyAdmin(pinOrHash) {
  const clean = String(pinOrHash || "").trim();
  if (!clean) return false;
  if (clean === ADMIN_HASH) return true;
  return _sha256Hex("EXIUM_SALES:ADMIN:NATIONAL:" + clean) === ADMIN_HASH;
}

function _readConfigMap(cfgSheet) {
  const lastRow = cfgSheet.getLastRow();
  const out = {};
  if (lastRow < 2) return out;
  const rows = cfgSheet.getRange(2, 1, lastRow - 1, 3).getValues();
  for (let i = 0; i < rows.length; i++) {
    const k = String(rows[i][0] || "").trim();
    const v = String(rows[i][1] || "");
    if (!k || !v) continue;
    try {
      out[k] = JSON.parse(v);
    } catch (err) {
      out[k] = v;
    }
  }
  return out;
}

function _writeConfigKeys(cfgSheet, patch) {
  const lastRow = cfgSheet.getLastRow();
  const existingRowByKey = {};
  if (lastRow >= 2) {
    const keys = cfgSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < keys.length; i++) {
      const k = String(keys[i][0] || "").trim();
      if (k) existingRowByKey[k] = i + 2;
    }
  }
  const nowStr = new Date().toISOString();
  Object.keys(patch).forEach((k) => {
    const jsonVal = JSON.stringify(patch[k]);
    if (existingRowByKey[k]) {
      cfgSheet.getRange(existingRowByKey[k], 2, 1, 2).setValues([[jsonVal, nowStr]]);
    } else {
      cfgSheet.appendRow([k, jsonVal, nowStr]);
    }
  });
}

function _jsonOut(obj, callback) {
  const text = JSON.stringify(obj);
  if (callback) {
    return ContentService.createTextOutput(callback + "(" + text + ");").setMimeType(
      ContentService.MimeType.JAVASCRIPT
    );
  }
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  const params = (e && e.parameter) || {};
  const action = String(params.action || "getConfig");
  const cb = params.callback ? String(params.callback).replace(/[^a-zA-Z0-9_$.]/g, "") : "";
  try {
    const { cfg } = _getSheets();
    if (action === "ping") {
      return _jsonOut({ ok: true, service: "exium-mups-config", ts: new Date().toISOString() }, cb);
    }
    const configMap = _readConfigMap(cfg);
    return _jsonOut({ ok: true, config: configMap }, cb);
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err) }, cb);
  }
}

function doPost(e) {
  try {
    const bodyText = e && e.postData && e.postData.contents ? e.postData.contents : "{}";
    const body = JSON.parse(bodyText);
    const action = String(body.action || "");
    const { cfg, log } = _getSheets();

    if (action === "getConfig") {
      return _jsonOut({ ok: true, config: _readConfigMap(cfg) });
    }

    if (action === "saveConfig") {
      if (!_verifyAdmin(body.admin_auth || body.pin || "")) {
        return _jsonOut({ ok: false, error: "Invalid Admin credentials" });
      }
      const allowedKeys = [
        "app_title",
        "brand_subtitle",
        "excluded_holidays",
        "award_rules",
        "congrats_rules",
        "top_leaderboard_limit",
        "budgets_2027"
      ];
      const patch = {};
      allowedKeys.forEach((k) => {
        if (body.config && Object.prototype.hasOwnProperty.call(body.config, k)) {
          patch[k] = body.config[k];
        }
      });
      _writeConfigKeys(cfg, patch);
      log.appendRow([new Date().toISOString(), "saveConfig", "Updated keys: " + Object.keys(patch).join(", ")]);
      return _jsonOut({ ok: true, config: _readConfigMap(cfg) });
    }

    return _jsonOut({ ok: false, error: "Unsupported action" });
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err) });
  }
}
