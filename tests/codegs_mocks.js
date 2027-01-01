/*
 * Apps Script 서비스 최소 모의 객체 (Code.gs 서버 로직 테스트용 · QuickJS 전용)
 * 실제 Google 환경이 아니라 메모리 안에서 스프레드시트/속성/로그를 흉내 냅니다.
 */
var __serverLogs = [];
var __propsStore = {};
var __uuidCounter = 0;

function __colIndex(letters) {
  var s = String(letters).replace(/[^A-Z]/gi, '').toUpperCase();
  var n = 0;
  for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}

function MockRange(sheet, r, c, nr, nc) {
  this.sheet = sheet; this.r = r; this.c = c; this.nr = nr || 1; this.nc = nc || 1;
}
MockRange.prototype.getValues = function () {
  var out = [];
  for (var i = 0; i < this.nr; i++) {
    var row = this.sheet.rows[this.r - 1 + i] || [];
    var line = [];
    for (var j = 0; j < this.nc; j++) line.push(row[this.c - 1 + j] === undefined ? '' : row[this.c - 1 + j]);
    out.push(line);
  }
  return out;
};
MockRange.prototype.setValues = function (vals) {
  for (var i = 0; i < vals.length; i++) {
    var ri = this.r - 1 + i;
    if (!this.sheet.rows[ri]) this.sheet.rows[ri] = [];
    for (var j = 0; j < vals[i].length; j++) this.sheet.rows[ri][this.c - 1 + j] = vals[i][j];
  }
  return this;
};
MockRange.prototype.setValue = function (v) { return this.setValues([[v]]); };
MockRange.prototype.setFontWeight = function () { return this; };
MockRange.prototype.setBackground = function () { return this; };
MockRange.prototype.setNumberFormat = function (f) { this.sheet.numberFormat = f; return this; };

function MockSheet(name) { this.name = name; this.rows = []; this.frozenRows = 0; this.numberFormat = ''; }
MockSheet.prototype.getName = function () { return this.name; };
MockSheet.prototype.getLastRow = function () {
  var last = 0;
  for (var i = 0; i < this.rows.length; i++) {
    var r = this.rows[i] || [];
    var any = false;
    for (var j = 0; j < r.length; j++) if (r[j] !== '' && r[j] !== undefined && r[j] !== null) any = true;
    if (any) last = i + 1;
  }
  return last;
};
MockSheet.prototype.getLastColumn = function () {
  var max = 0;
  this.rows.forEach(function (r) { max = Math.max(max, r ? r.length : 0); });
  return max;
};
MockSheet.prototype.getRange = function (a, b, c, d) {
  if (typeof a === 'string') {
    if (a.indexOf(':') >= 0) {
      var p = a.split(':');
      var sc = __colIndex(p[0]);
      var ec = __colIndex(p[1]);
      return new MockRange(this, 1, sc, Math.max(1, this.getLastRow()), ec - sc + 1);
    }
    return new MockRange(this, 1, 1, 1, 1);
  }
  return new MockRange(this, a, b, c, d);
};
MockSheet.prototype.appendRow = function (vals) {
  var idx = this.getLastRow();
  this.rows[idx] = vals.slice();
};
MockSheet.prototype.deleteRow = function (rowIndex) { this.rows.splice(rowIndex - 1, 1); };
MockSheet.prototype.setFrozenRows = function (n) { this.frozenRows = n; };
MockSheet.prototype.getMaxRows = function () { return 1000; };

var __mockSheet = null;
var __mockSheets = {};
var __mockTz = '';
var SpreadsheetApp = {
  getActiveSpreadsheet: function () {
    return {
      getSheetByName: function (name) { return Object.prototype.hasOwnProperty.call(__mockSheets, name) ? __mockSheets[name] : null; },
      insertSheet: function (name) {
        var sh = new MockSheet(name);
        __mockSheets[name] = sh;
        if (name === 'Transactions' || !__mockSheet) __mockSheet = sh;
        return sh;
      },
      setSpreadsheetTimeZone: function (tz) { __mockTz = tz; }
    };
  }
};

var ContentService = {
  MimeType: { JSON: 'application/json' },
  createTextOutput: function (s) {
    return {
      content: String(s), mime: '',
      setMimeType: function (m) { this.mime = m; return this; },
      getContent: function () { return this.content; }
    };
  }
};

var LockService = {
  getScriptLock: function () {
    return { waitLock: function () { return true; }, releaseLock: function () {} };
  }
};

var PropertiesService = {
  getScriptProperties: function () {
    return {
      getProperty: function (k) { return Object.prototype.hasOwnProperty.call(__propsStore, k) ? __propsStore[k] : null; },
      setProperty: function (k, v) { __propsStore[k] = String(v); }
    };
  }
};

var Utilities = {
  getUuid: function () {
    __uuidCounter += 1;
    var hex = ('00000000' + __uuidCounter.toString(16)).slice(-8);
    return hex + '-aaaa-4bbb-8ccc-' + hex;
  },
  formatDate: function (date, tz, fmt) {
    var offset = (tz === 'Asia/Seoul') ? 9 * 3600 * 1000 : 0;
    var d = new Date(date.getTime() + offset);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return String(fmt)
      .replace(/yyyy/g, String(d.getUTCFullYear()))
      .replace(/MM/g, p(d.getUTCMonth() + 1))
      .replace(/dd/g, p(d.getUTCDate()))
      .replace(/HH/g, p(d.getUTCHours()))
      .replace(/mm/g, p(d.getUTCMinutes()))
      .replace(/ss/g, p(d.getUTCSeconds()));
  }
};

var Logger = {
  log: function (s) { __serverLogs.push(String(s)); }
};
