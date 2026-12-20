/**
 * KTX 출발 알림 — Code.gs (v2, 2026-12-18)
 * 구글 시트에 붙은 Apps Script. 웹앱 화면(Index.html) + 5분 트리거(tick)로 ntfy 푸시를 보낸다.
 * v2: GitHub Pages 시작 페이지(web/index.html) + 접근 키(VIEW_KEY) 방식, 선호 버스(경기·서울 버스 API) 경로,
 *     실시간 도착 기준 '지금 나가세요'(1분 트리거 liveTick), 버스 도착 기록으로 요일별 시간표 학습
 *
 * 스크립트 속성(키)
 *   KAKAO_REST_KEY      카카오 REST API 키 (주소→좌표, 대중교통 경로)
 *   GOOGLE_MAPS_KEY     (선택) Google Routes API 키 — 도착 시각 기준 경로
 *   DATA_GO_KR_KEY      (선택) 공공데이터포털 일반 인증키(Decoding) — TAGO 열차정보, 경기·서울 버스 API, 공휴일
 *   ANTHROPIC_API_KEY   (선택) Claude API 키 — 예매 문자·캡처 읽기
 *   NTFY_TOPIC          ntfy 주제 이름 (길고 무작위로)
 *   NTFY_TOKEN          (선택) ntfy 접근 토큰
 */

var SHEET = { settings: '설정', stations: '역', trips: '여정', log: '알림로그', tago: '_역코드', bus: '버스', busLog: '버스기록', rideLog: '승차기록' };
var CLAUDE_MODEL = 'claude-haiku-5-5';
var KEY_NAMES = ['KAKAO_REST_KEY', 'GOOGLE_MAPS_KEY', 'DATA_GO_KR_KEY', 'ANTHROPIC_API_KEY', 'NTFY_TOPIC', 'NTFY_TOKEN'];

var DEFAULT_SETTINGS = [
  ['home_address', '', '집 주소'],
  ['home_lat', '', '집 위도 (주소로 자동 입력)'],
  ['home_lng', '', '집 경도 (주소로 자동 입력)'],
  ['home_label', '', '확인된 주소'],
  ['provider', 'kakao', '경로 계산: kakao | google | manual'],
  ['safety_min', '10', '추가 안전 여유(분)'],
  ['safety_pct', '10', '소요시간 비례 안전 여유(%)'],
  ['round_min', '5', '출발 권장 시각 내림 단위(분)'],
  ['min_board_min', '5', '마지노선: 열차 출발 몇 분 전까지 역 도착'],
  ['alert_offsets', '30,10,0', '출발 권장 시각 기준 알림(분 전, 쉼표)'],
  ['eve_time', '21:00', '전날 안내 시각 (빈칸이면 끔)'],
  ['refresh_hours', '3', '출발 몇 시간 전에 경로 재계산'],
  ['first_transit', '05:30', '이 시각 이전 출발이면 첫차 경고'],
  ['calendar', 'N', '구글 캘린더에 출발 일정 등록 (Y/N)'],
  ['ntfy_server', 'https://ntfy.sh', 'ntfy 서버 주소'],
  ['VIEW_KEY', '', '웹앱 접근 키 (setup이 자동 생성, 시작 페이지 주소 #k= 값)'],
  ['live_lead_min', '30', '선호 버스: 권장 출발 몇 분 전부터 실시간 도착 확인'],
  ['bus_log', 'weekend', '버스 도착 기록: weekend(토·일·공휴일) | all(매일) | off'],
  ['bus_log_hours', '06-23', '버스 도착 기록 시간대 (시작-끝 시)']
];

var DEFAULT_STATIONS = [
  // 역명, 위도, 경도, 역도착여유(분), 수동소요(분), 최근소요(분)
  ['서울', 37.5547, 126.9707, 15, 50, ''],
  ['광명', 37.4164, 126.8848, 15, 50, '']
];

var TRIP_COLS = [
  ['id', 'id'], ['status', '상태'], ['date', '출발일'], ['time', '열차시각'], ['station', '출발역'],
  ['dest', '도착역'], ['train', '열차'], ['memo', '메모'], ['provider', '경로제공'], ['travelMin', '소요분'],
  ['safetyMin', '여유분'], ['arriveBy', '역도착목표'], ['leaveAt', '권장출발'], ['latestAt', '마지노선'],
  ['routeSummary', '경로요약'], ['calcAt', '계산시각'], ['sent', '알림기록'], ['calId', '캘린더ID'],
  ['createdAt', '등록'], ['source', '출처'], ['note', '비고'], ['mode', '경로방식'], ['busInfo', '버스계획']
];

var BUS_COLS = [
  ['station', '역'], ['on', '사용'], ['src', '출처'], ['route', '노선'], ['routeId', '노선ID'], ['arsId', '정류장번호'],
  ['stationId', '정류장ID'], ['staOrder', '정류장순번'], ['stopName', '승차정류장'], ['alightName', '하차정류장'],
  ['alightOrder', '하차순번'], ['walkMin', '집→정류장(분)'], ['rideMin', '승차(분)'], ['afterMin', '하차→역(분)'],
  ['safetyMin', '버스여유(분)'], ['dir', '방향'], ['info', '운행정보'], ['updated', '갱신'], ['nStops', '노선정류장수']
];

/* ================= 웹앱 ================= */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var s = getSettings();
  var ok = !!p.k && p.k === s.VIEW_KEY;
  if (p.api === 'app') {               // 시작 페이지가 키 확인용으로 부름
    var body = ok ? { ok: true, app: { title: 'KTX 출발' } } : { ok: false, error: '접근 키가 올바르지 않습니다' };
    return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
  }
  if (!ok) {
    return HtmlService.createHtmlOutput('<p style="font:16px sans-serif;padding:24px">주소에 접근 키(?k=...)가 필요합니다. 시트 \'설정\' 탭의 VIEW_KEY 값을 확인하세요.</p>')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  var t = HtmlService.createTemplateFromFile('Index');
  t.viewKey = s.VIEW_KEY;
  return t.evaluate()
    .setTitle('KTX 출발 알림')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .addMetaTag('apple-mobile-web-app-capable', 'yes')
    .addMetaTag('mobile-web-app-capable', 'yes')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** 화면에서 부르는 단일 창구: 접근 키 확인 후 허용된 함수만 실행 */
var API_NAMES = ['apiGetState', 'apiSaveSettings', 'apiSaveKeys', 'apiSetHome', 'apiCompareStations', 'apiSaveTrip', 'apiRecalc',
  'apiDeleteTrip', 'apiSearchTrains', 'apiParseTicket', 'apiTestNotify', 'apiInstallTriggers',
  'apiBusFind', 'apiBusSave', 'apiBusDelete', 'apiBusLive', 'apiBusTimetable'];
function apiCall(key, name, args) {
  var s = getSettings();
  if (!key || key !== s.VIEW_KEY) throw new Error('접근 키가 올바르지 않습니다');
  if (API_NAMES.indexOf(name) < 0) throw new Error('허용되지 않은 요청: ' + name);
  var fns = { apiGetState: apiGetState, apiSaveSettings: apiSaveSettings, apiSaveKeys: apiSaveKeys, apiSetHome: apiSetHome,
    apiCompareStations: apiCompareStations, apiSaveTrip: apiSaveTrip, apiRecalc: apiRecalc, apiDeleteTrip: apiDeleteTrip,
    apiSearchTrains: apiSearchTrains, apiParseTicket: apiParseTicket, apiTestNotify: apiTestNotify, apiInstallTriggers: apiInstallTriggers,
    apiBusFind: apiBusFind, apiBusSave: apiBusSave, apiBusDelete: apiBusDelete, apiBusLive: apiBusLive, apiBusTimetable: apiBusTimetable };
  return fns[name].apply(null, args || []);
}

/* ================= 설치 ================= */

/** 처음 한 번 실행: 시트 만들기 */
function setup() {
  var ss = ss_();
  var st = ss.getSheetByName(SHEET.settings) || ss.insertSheet(SHEET.settings);
  if (st.getLastRow() === 0) {
    st.getRange(1, 1, 1, 3).setValues([['항목', '값', '설명']]).setFontWeight('bold');
    st.getRange('B:B').setNumberFormat('@');
    st.getRange(2, 1, DEFAULT_SETTINGS.length, 3).setValues(DEFAULT_SETTINGS);
    st.setColumnWidth(1, 140); st.setColumnWidth(2, 220); st.setColumnWidth(3, 320);
  } else {
    var have = st.getRange(2, 1, Math.max(1, st.getLastRow() - 1), 1).getValues().map(function (r) { return r[0]; });
    DEFAULT_SETTINGS.forEach(function (row) { if (have.indexOf(row[0]) < 0) st.appendRow(row); });
  }
  var ss2 = ss.getSheetByName(SHEET.stations) || ss.insertSheet(SHEET.stations);
  if (ss2.getLastRow() === 0) {
    ss2.getRange(1, 1, 1, 6).setValues([['역명', '위도', '경도', '역도착여유(분)', '수동소요(분)', '최근소요(분)']]).setFontWeight('bold');
    ss2.getRange(2, 1, DEFAULT_STATIONS.length, 6).setValues(DEFAULT_STATIONS);
  }
  var tr = ss.getSheetByName(SHEET.trips) || ss.insertSheet(SHEET.trips);
  if (tr.getLastRow() === 0) {
    tr.getRange('A:Z').setNumberFormat('@');
    tr.setFrozenRows(1);
  }
  // v2에서 늘어난 열 이름까지 머리글을 항상 맞춤
  tr.getRange(1, 1, 1, TRIP_COLS.length).setValues([TRIP_COLS.map(function (c) { return c[1]; })]).setFontWeight('bold');
  var bu = ss.getSheetByName(SHEET.bus) || ss.insertSheet(SHEET.bus);
  if (bu.getLastRow() === 0) { bu.getRange('A:Z').setNumberFormat('@'); bu.setFrozenRows(1); }
  bu.getRange(1, 1, 1, BUS_COLS.length).setValues([BUS_COLS.map(function (c) { return c[1]; })]).setFontWeight('bold');
  var rl = ss.getSheetByName(SHEET.rideLog) || ss.insertSheet(SHEET.rideLog);
  if (rl.getLastRow() === 0) {
    rl.getRange('A:I').setNumberFormat('@');
    rl.getRange(1, 1, 1, 9).setValues([['날짜', '요일구분', '승차시각', '하차시각', '소요(분)', '노선', '정류장번호', '차량', '내 여정']]).setFontWeight('bold');
    rl.setFrozenRows(1);
  }
  var bl = ss.getSheetByName(SHEET.busLog) || ss.insertSheet(SHEET.busLog);
  if (bl.getLastRow() === 0) {
    bl.getRange('A:G').setNumberFormat('@');
    bl.getRange(1, 1, 1, 7).setValues([['날짜', '요일구분', '도착시각', '노선', '정류장번호', '차량', '기록시각']]).setFontWeight('bold');
    bl.setFrozenRows(1);
  }
  var lg = ss.getSheetByName(SHEET.log) || ss.insertSheet(SHEET.log);
  if (lg.getLastRow() === 0) {
    lg.getRange(1, 1, 1, 5).setValues([['시각', '여정ID', '종류', '제목', '결과']]).setFontWeight('bold');
  }
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  if (!getSettings().VIEW_KEY) saveSettings_({ VIEW_KEY: Utilities.getUuid().replace(/-/g, '') });
  Logger.log('VIEW_KEY = ' + getSettings().VIEW_KEY);
  return '설정 완료 · VIEW_KEY = ' + getSettings().VIEW_KEY;
}

/** 5분 간격 트리거 설치 (중복 제거 후) */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'tick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  return '자동 알림 켜짐 (5분 간격 점검)';
}

function triggersOn_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'tick'; });
}

/* ================= 저장소 ================= */

function ss_() {
  var active = null;
  try { active = SpreadsheetApp.getActive(); } catch (e) { active = null; }
  if (active) return active;
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('시트를 찾을 수 없습니다. setup()을 먼저 실행하세요.');
  return SpreadsheetApp.openById(id);
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) { setup(); sh = ss_().getSheetByName(name); }
  return sh;
}

function prop_(k) {
  var v = PropertiesService.getScriptProperties().getProperty(k) || '';
  if (k === 'KAKAO_REST_KEY') v = v.replace(/^KakaoAK\s+/i, '');
  return v.trim();
}

function getSettings() {
  var sh = sheet_(SHEET.settings);
  var vals = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 2).getDisplayValues();
  var s = {};
  DEFAULT_SETTINGS.forEach(function (r) { s[r[0]] = r[1]; });
  vals.forEach(function (r) { if (r[0]) s[r[0]] = String(r[1]).trim(); });
  return s;
}

function saveSettings_(patch) {
  var sh = sheet_(SHEET.settings);
  var n = Math.max(1, sh.getLastRow() - 1);
  var keys = sh.getRange(2, 1, n, 1).getValues().map(function (r) { return r[0]; });
  Object.keys(patch).forEach(function (k) {
    var i = keys.indexOf(k);
    var v = patch[k] == null ? '' : String(patch[k]);
    if (i >= 0) sh.getRange(i + 2, 2).setValue(v);
    else { sh.appendRow([k, v, '']); keys.push(k); }
  });
}

function getStations() {
  var sh = sheet_(SHEET.stations);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues()
    .filter(function (r) { return r[0]; })
    .map(function (r, i) {
      return { row: i + 2, name: normStation(r[0]), lat: +r[1], lng: +r[2], bufferMin: +r[3] || 0,
               manualMin: +r[4] || 0, recentMin: r[5] === '' ? null : +r[5] };
    });
}

function findStation_(stations, name) {
  var n = normStation(name);
  for (var i = 0; i < stations.length; i++) if (stations[i].name === n) return stations[i];
  return null;
}

function readTrips_() {
  var sh = sheet_(SHEET.trips);
  if (sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, TRIP_COLS.length).getDisplayValues();
  return vals.map(function (r, i) {
    var t = { _row: i + 2 };
    TRIP_COLS.forEach(function (c, j) { t[c[0]] = r[j]; });
    t.travelMin = t.travelMin === '' ? null : +t.travelMin;
    t.safetyMin = t.safetyMin === '' ? null : +t.safetyMin;
    return t;
  }).filter(function (t) { return t.id; });
}

function writeTrip_(t) {
  var sh = sheet_(SHEET.trips);
  var row = TRIP_COLS.map(function (c) { var v = t[c[0]]; return v == null ? '' : String(v); });
  if (t._row) {
    sh.getRange(t._row, 1, 1, row.length).setValues([row]);
  } else {
    sh.appendRow(row);
    t._row = sh.getLastRow();
  }
}

function log_(tripId, kind, title, result) {
  try {
    sheet_(SHEET.log).appendRow([stamp(new Date()), tripId || '', kind, title || '', result || '']);
  } catch (e) { /* 로그 실패는 무시 */ }
}

function home_(s) {
  if (s.home_lat === '' || s.home_lng === '' || s.home_lat == null) return null;
  return { lat: +s.home_lat, lng: +s.home_lng, address: s.home_label || s.home_address };
}

/* ================= HTTP ================= */

function fetchJson_(url, opt) {
  opt = opt || {};
  opt.muteHttpExceptions = true;
  var res = UrlFetchApp.fetch(url, opt);
  var code = res.getResponseCode();
  var text = res.getContentText();
  var json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  if (code >= 400 || json === null) {
    var reason = '';
    var m = /<returnAuthMsg>([^<]+)/.exec(text) || /<returnReasonCode>([^<]+)/.exec(text);
    if (m) reason = m[1];
    else if (json && json.error) reason = json.error.message || JSON.stringify(json.error);
    else if (json && (json.msg || json.message)) reason = json.msg || json.message;
    else reason = text.slice(0, 160);
    throw new Error('HTTP ' + code + ' ' + reason);
  }
  return json;
}

/* ================= 주소 → 좌표 ================= */

function geocode_(address) {
  var a = String(address || '').trim();
  var mm = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(a);
  if (mm) return { lat: +mm[1], lng: +mm[2], label: '좌표 직접 입력' };
  var kakao = prop_('KAKAO_REST_KEY');
  if (kakao) {
    var h = { headers: { Authorization: 'KakaoAK ' + kakao } };
    var j = fetchJson_('https://dapi.kakao.com/v2/local/search/address.json?query=' + encodeURIComponent(a), h);
    var d = j.documents && j.documents[0];
    if (!d) {
      j = fetchJson_('https://dapi.kakao.com/v2/local/search/keyword.json?query=' + encodeURIComponent(a), h);
      d = j.documents && j.documents[0];
      if (d) return { lat: +d.y, lng: +d.x, label: d.place_name + ' (' + (d.road_address_name || d.address_name) + ')' };
    } else {
      return { lat: +d.y, lng: +d.x, label: (d.road_address && d.road_address.address_name) || d.address_name };
    }
    throw new Error('주소를 찾지 못했습니다: ' + a);
  }
  var g = prop_('GOOGLE_MAPS_KEY');
  if (g) {
    var gj = fetchJson_('https://maps.googleapis.com/maps/api/geocode/json?language=ko&region=kr&address=' +
      encodeURIComponent(a) + '&key=' + encodeURIComponent(g));
    var r = gj.results && gj.results[0];
    if (r) return { lat: r.geometry.location.lat, lng: r.geometry.location.lng, label: r.formatted_address };
    throw new Error('주소를 찾지 못했습니다 (' + gj.status + ')');
  }
  throw new Error('카카오 또는 구글 키가 필요합니다. 좌표를 "37.55,126.97"처럼 직접 넣어도 됩니다.');
}

/* ================= 경로 ================= */

function routeKakao_(home, st) {
  var key = prop_('KAKAO_REST_KEY');
  if (!key) throw new Error('KAKAO_REST_KEY 없음');
  var url = 'https://dapi.kakao.com/v2/routing/publictraffic?start_x=' + home.lng + '&start_y=' + home.lat +
    '&end_x=' + st.lng + '&end_y=' + st.lat + '&s_name=' + encodeURIComponent('집') +
    '&e_name=' + encodeURIComponent(st.name + '역');
  var j = fetchJson_(url, { headers: { Authorization: 'KakaoAK ' + key } });
  var r = summarizeKakao(j);
  r.provider = 'kakao';
  return r;
}

function routeGoogle_(home, st, arrivalTarget, address) {
  var key = prop_('GOOGLE_MAPS_KEY');
  if (!key) throw new Error('GOOGLE_MAPS_KEY 없음');
  var origin = home ? { location: { latLng: { latitude: home.lat, longitude: home.lng } } } : { address: address };
  var body = {
    origin: origin,
    destination: { location: { latLng: { latitude: st.lat, longitude: st.lng } } },
    travelMode: 'TRANSIT',
    arrivalTime: arrivalTarget.toISOString(),
    languageCode: 'ko',
    regionCode: 'KR'
  };
  var j = fetchJson_('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
    headers: { 'X-Goog-Api-Key': key,
               'X-Goog-FieldMask': 'routes.duration,routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.transitDetails' }
  });
  var r = summarizeGoogle(j, arrivalTarget);
  r.provider = 'google';
  return r;
}

/** 여정 하나의 경로·출발 시각 다시 계산 (t를 직접 바꾼다) */
function recalcTrip_(t, s, stations) {
  stations = stations || getStations();
  var st = findStation_(stations, t.station);
  if (!st) throw new Error('역 목록에 없는 출발역: ' + t.station + ' ("역" 시트에 추가하세요)');
  if (t.mode === 'bus') {
    var prof = busProfile_(t.station);
    if (prof && prof.on !== 'N') return recalcBus_(t, s, st, prof);
    t.note = '선호 버스 설정이 없어 일반 경로로 계산했어요';
    t.mode = '';
  }
  t.busInfo = '';
  var dep = kst(t.date, t.time);
  var home = home_(s);
  var fixed = +s.safety_min || 0;
  var r = null, note = '';
  var provider = s.provider || 'kakao';
  try {
    if (provider === 'google') {
      var target = new Date(dep.getTime() - (st.bufferMin + fixed) * MIN_MS);
      r = routeGoogle_(home, st, target, s.home_address);
    } else if (provider === 'kakao') {
      if (!home) throw new Error('집 좌표가 없습니다');
      r = routeKakao_(home, st);
    }
  } catch (e) {
    note = '경로 조회 실패 → 수동 소요시간 사용: ' + e.message;
    r = null;
  }
  if (!r) r = { travelMin: st.manualMin || 60, summary: '수동 설정 소요시간', provider: 'manual' };
  var plan = computePlan({
    trainDepart: dep, travelMin: r.travelMin, stationBufferMin: st.bufferMin,
    safetyFixedMin: fixed, safetyPct: +s.safety_pct || 0, roundMin: +s.round_min || 1,
    minBoardMin: +s.min_board_min || 5, providerLeaveAt: r.leaveAt || null
  });
  t.provider = r.provider;
  t.travelMin = r.travelMin;
  t.safetyMin = plan.safetyMin;
  t.arriveBy = stamp(plan.arriveBy);
  t.leaveAt = stamp(plan.leaveAt);
  t.latestAt = stamp(plan.latestAt);
  t.routeSummary = r.summary;
  t.calcAt = stamp(new Date());
  t.note = note || (t.note === '선호 버스 설정이 없어 일반 경로로 계산했어요' ? t.note : '');
  try {
    if (r.provider !== 'manual') sheet_(SHEET.stations).getRange(st.row, 6).setValue(r.travelMin);
  } catch (e2) { /* 무시 */ }
  if (String(s.calendar).toUpperCase() === 'Y') {
    try { upsertCalendar_(t, s, st); } catch (e3) { t.note = (t.note ? t.note + ' / ' : '') + '캘린더 실패: ' + e3.message; }
  }
  return t;
}

/* ================= 캘린더 ================= */

function upsertCalendar_(t, s, st) {
  var cal = CalendarApp.getDefaultCalendar();
  var start = parseStamp(t.leaveAt);
  var end = kst(t.date, t.time);
  var title = '🚆 집에서 출발 → ' + t.station + '역 (' + (t.train ? t.train + ' ' : '') + t.time + ')';
  var desc = tripLabel(t) + '\n역까지 약 ' + t.travelMin + '분 · ' + (t.routeSummary || '') +
             '\n' + kakaoMapLink(home_(s), st);
  var ev = null;
  if (t.calId) { try { ev = cal.getEventById(t.calId); } catch (e) { ev = null; } }
  if (ev) { ev.setTime(start, end); ev.setTitle(title); ev.setDescription(desc); }
  else { ev = cal.createEvent(title, start, end, { description: desc, location: t.station + '역' }); t.calId = ev.getId(); }
  ev.removeAllReminders();
  parseOffsets(s.alert_offsets).slice(0, 5).forEach(function (m) { ev.addPopupReminder(m); });
}

function deleteCalendar_(t) {
  if (!t.calId) return;
  try { var ev = CalendarApp.getDefaultCalendar().getEventById(t.calId); if (ev) ev.deleteEvent(); } catch (e) { /* 무시 */ }
}

/* ================= 알림 (ntfy) ================= */

function sendNtfy_(msg, opt) {
  opt = opt || {};
  var topic = prop_('NTFY_TOPIC');
  if (!topic) throw new Error('NTFY_TOPIC 없음');
  var s = opt.settings || getSettings();
  var server = (s.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, '');
  var body = { topic: topic, title: msg.title, message: msg.body, priority: msg.priority || 3, tags: msg.tags || [] };
  if (opt.click) body.click = opt.click;
  if (opt.sequenceId) body.sequence_id = opt.sequenceId;   // 같은 여정 알림은 휴대폰에서 하나로 갱신
  if (opt.deliverAt) body.delay = String(Math.floor(opt.deliverAt.getTime() / 1000));
  var headers = {};
  var tok = prop_('NTFY_TOKEN');
  if (tok) headers.Authorization = 'Bearer ' + tok;
  var res = UrlFetchApp.fetch(server, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
    headers: headers, muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    var txt = res.getContentText(), code = '';
    try { code = String(JSON.parse(txt).code || ''); } catch (e) { code = ''; }
    // Apps Script는 구글 공용 IP로 나가서, 토큰 없이 보내면 다른 이용자와 하루 한도(ntfy.sh 250건)를 나눠 씀
    if (!tok && /^429/.test(code)) {
      throw new Error('ntfy ' + code + ': 구글 서버 공용 주소의 하루 전송 한도가 찼어요. ntfy.sh 무료 계정의 접근 토큰을 NTFY_TOKEN에 넣으면 내 계정 한도로 보냅니다.');
    }
    if (/^401|^403/.test(code)) throw new Error('ntfy ' + code + ': 토큰이 틀렸거나 이 주제에 쓸 권한이 없어요.');
    throw new Error('ntfy ' + res.getResponseCode() + ' ' + txt.slice(0, 160));
  }
  return true;
}

/* ================= 트리거 ================= */

/** 5분마다 실행: 재계산, 전날 안내, 출발 알림, 지난 여정 정리 */
function tick() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var s = getSettings();
    var stations = getStations();
    var now = new Date();
    var refreshMs = (+s.refresh_hours || 3) * 3600 * 1000;
    readTrips_().filter(function (t) { return t.status === '예정'; }).forEach(function (t) {
      try {
        var dep = kst(t.date, t.time);
        if (now.getTime() > dep.getTime() + 30 * MIN_MS) {
          t.status = '완료';
          t.routeSummary = '';           // 카카오맵 API 응답은 이동이 끝나면 지운다 (저장 제한 정책)
          writeTrip_(t);
          return;
        }
        var sent = {};
        try { sent = JSON.parse(t.sent || '{}'); } catch (e) { sent = {}; }
        if (!t.leaveAt) recalcTrip_(t, s, stations);
        var leave = parseStamp(t.leaveAt);
        if (!sent.refresh && now.getTime() >= leave.getTime() - refreshMs && now.getTime() < dep.getTime()) {
          var oldHM = fmt(leave, 'HH:mm');
          recalcTrip_(t, s, stations);
          sent.refresh = stamp(now);
          var newLeave = parseStamp(t.leaveAt);
          if (Math.abs(newLeave - leave) >= 3 * MIN_MS && now < newLeave) {
            notifyTrip_(t, s, stations, 'change', { oldHM: oldHM }, null);
          }
        }
        dueAlerts(t, s, now, sent).forEach(function (d) {
          if (d.skip) { sent[d.item.key] = 'skip'; return; }
          // 선호 버스 여정: 실시간 출발 안내를 보낸 뒤에는 계획 기준 알림 대신 실시간 알림만 보냄
          if (t.mode === 'bus' && d.item.kind === 'alert' && (sent.livePlan || (d.item.off === 0 && sent.live))) { sent[d.item.key] = 'live'; return; }
          var ok = notifyTrip_(t, s, stations, d.item.kind, { off: d.item.off }, d.deliverAt);
          sent[d.item.key] = ok ? stamp(d.deliverAt || now) : 'fail';
        });
        t.sent = JSON.stringify(sent);
        writeTrip_(t);
      } catch (e) {
        log_(t.id, 'error', '', e.message);
      }
    });
    syncLiveTrigger_(s, now);
    try { busLogTick_(s, now); } catch (e4) { log_('', 'buslog', '', e4.message); }
  } finally {
    lock.releaseLock();
  }
}

function notifyTrip_(t, s, stations, kind, extra, deliverAt) {
  var st = findStation_(stations, t.station);
  var leave = parseStamp(t.leaveAt);
  extra = extra || {};
  extra.early = s.provider !== 'manual' && leave && isBeforeFirstTransit(leave, s.first_transit);
  if (kind === 'alert' && leave) extra.remain = Math.round((leave.getTime() - (deliverAt || new Date()).getTime()) / MIN_MS);
  var msg = buildMessage(kind, t, extra);
  try {
    sendNtfy_(msg, { settings: s, deliverAt: deliverAt, click: kakaoMapLink(home_(s), st), sequenceId: 'ktx-' + t.id });
    log_(t.id, kind + (extra.off != null ? extra.off : ''), msg.title, deliverAt ? '예약 ' + stamp(deliverAt) : '전송');
    return true;
  } catch (e) {
    log_(t.id, kind, msg.title, '실패: ' + e.message);
    return false;
  }
}

/* ================= 예매 정보 읽기 ================= */

function claudeParse_(text, imageB64, mime) {
  var key = prop_('ANTHROPIC_API_KEY');
  var today = fmt(new Date(), 'yyyy-MM-dd');
  var content = [];
  if (imageB64) content.push({ type: 'image', source: { type: 'base64', media_type: mime || 'image/jpeg', data: imageB64 } });
  content.push({ type: 'text', text:
    '오늘은 ' + today + '(한국 시간)입니다. 아래 ' + (imageB64 ? '승차권 캡처와 ' : '') +
    '텍스트에서 열차 승차권(가는 편·오는 편 모두)을 찾아 save_tickets 도구로 반환하세요.\n' +
    '- 연도가 없으면 오늘 이후 가장 가까운 날짜\n- 시각은 24시간 HH:MM\n- 역 이름은 "역"을 빼고(예: 서울, 광명, 부산)\n' +
    '- 열차는 "KTX 101", "KTX-산천 215"처럼\n- 승차권 영수증이면 \'이용일자\'가 출발일이고 발행일시·판매일자·승인일자는 무시\n- 승차권이 아니면 빈 목록\n\n' + (text || '') });
  var payload = {
    model: CLAUDE_MODEL,
    max_tokens: 1024,
    tools: [{
      name: 'save_tickets',
      description: '읽어 낸 승차권 목록',
      input_schema: {
        type: 'object',
        properties: {
          tickets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string', description: 'YYYY-MM-DD' },
                departTime: { type: 'string', description: 'HH:MM' },
                depStation: { type: 'string' },
                arrStation: { type: 'string' },
                arrTime: { type: 'string' },
                train: { type: 'string' },
                seat: { type: 'string', description: '예: 5호차 7A' }
              },
              required: ['date', 'departTime', 'depStation']
            }
          }
        },
        required: ['tickets']
      }
    }],
    tool_choice: { type: 'tool', name: 'save_tickets' },
    messages: [{ role: 'user', content: content }]
  };
  var j = fetchJson_('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload),
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
  });
  var use = (j.content || []).filter(function (c) { return c.type === 'tool_use'; })[0];
  var list = (use && use.input && use.input.tickets) || [];
  return list.map(function (x) {
    return { date: x.date, time: x.departTime, station: normStation(x.depStation), dest: normStation(x.arrStation || ''),
             arrTime: x.arrTime || '', train: x.train || '', seat: x.seat || '' };
  });
}

/* ================= TAGO 열차정보 ================= */

var TAGO_BASE = 'https://apis.data.go.kr/1613000/TrainInfo/';

function tagoFetch_(op, params) {
  var key = prop_('DATA_GO_KR_KEY');
  if (!key) throw new Error('DATA_GO_KR_KEY 없음 (공공데이터포털 TAGO 열차정보 활용신청 필요)');
  if (key.indexOf('%') >= 0) key = decodeURIComponent(key);   // Encoding 키를 넣었어도 동작하도록
  var qs = Object.keys(params || {}).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  return fetchJson_(TAGO_BASE + op + '?serviceKey=' + encodeURIComponent(key) + '&_type=json&' + qs);
}

/** 역 이름 → TAGO 역 ID (전국 역 목록을 한 번 받아 _역코드 시트에 보관) */
function tagoStationId_(name) {
  var n = normStation(name);
  var sh = ss_().getSheetByName(SHEET.tago);
  var load = function () {
    var map = {};
    if (sh && sh.getLastRow() > 1) {
      sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { map[normStation(r[0])] = r[1]; });
    }
    return map;
  };
  var map = load();
  if (map[n]) return map[n];
  if (!sh || sh.getLastRow() < 2) {
    var rows = [];
    tagoItems(tagoFetch_('GetCtyCodeList', {})).forEach(function (c) {
      var code = pick_(c, 'citycode');
      tagoItems(tagoFetch_('GetCtyAcctoTrainSttnList', { cityCode: code, numOfRows: 500, pageNo: 1 })).forEach(function (it) {
        rows.push([pick_(it, 'nodename'), pick_(it, 'nodeid')]);
      });
    });
    if (!rows.length) throw new Error('TAGO 역 목록을 받지 못했습니다');
    sh = sh || ss_().insertSheet(SHEET.tago);
    sh.clear();
    sh.getRange(1, 1, 1, 2).setValues([['역명', '역ID']]);
    sh.getRange(2, 1, rows.length, 2).setValues(rows);
    map = load();
  }
  if (!map[n]) throw new Error('TAGO 역 목록에 없는 역: ' + name);
  return map[n];
}

/* ================= 화면용 API (google.script.run) ================= */

function view_(t, s, stations, now) {
  var st = findStation_(stations, t.station);
  var leave = parseStamp(t.leaveAt);
  var sent = {};
  try { sent = JSON.parse(t.sent || '{}'); } catch (e) { sent = {}; }
  var schedule = buildSchedule(t, s).map(function (it) {
    return { key: it.key, label: it.kind === 'eve' ? '전날 안내' : (it.off === 0 ? '출발 시각' : it.off + '분 전'),
             at: fmt(it.at, it.kind === 'eve' ? 'M/d HH:mm' : 'HH:mm'), state: sent[it.key] || '' };
  });
  return {
    id: t.id, status: t.status, date: t.date, time: t.time, station: t.station, dest: t.dest, train: t.train,
    memo: t.memo, provider: t.provider, travelMin: t.travelMin, safetyMin: t.safetyMin,
    bufferMin: st ? st.bufferMin : null,
    arriveBy: t.arriveBy, leaveAt: t.leaveAt, latestAt: t.latestAt, routeSummary: t.routeSummary, calcAt: t.calcAt,
    note: t.note, source: t.source,
    depIso: t.date && t.time ? kst(t.date, t.time).toISOString() : '',
    leaveIso: leave ? leave.toISOString() : '',
    dateLabel: t.date ? fmt(kst(t.date, '12:00'), 'M월 d일 (E)') : '',
    early: !!(leave && s.provider !== 'manual' && isBeforeFirstTransit(leave, s.first_transit)),
    mapLink: kakaoMapLink(home_(s), st),
    schedule: schedule,
    mode: t.mode || '',
    bus: t.mode === 'bus' && t.busInfo ? safeJson_(t.busInfo) : null,
    actual: sent.actual || null
  };
}

function safeJson_(v) { try { return JSON.parse(v); } catch (e) { return null; } }

function apiGetState() {
  var s = getSettings();
  var stations = getStations();
  var now = new Date();
  var trips = readTrips_().map(function (t) { return view_(t, s, stations, now); })
    .sort(function (a, b) { return a.depIso < b.depIso ? -1 : 1; });
  var keys = {};
  KEY_NAMES.forEach(function (k) { keys[k] = !!prop_(k); });
  return {
    settings: s,
    stations: stations.map(function (x) { return { name: x.name, lat: x.lat, lng: x.lng, bufferMin: x.bufferMin, manualMin: x.manualMin, recentMin: x.recentMin }; }),
    trips: trips, keys: keys, triggers: triggersOn_(), now: now.toISOString(), today: fmt(now, 'yyyy-MM-dd'),
    buses: readBuses_().map(busView_)
  };
}

function apiSaveSettings(patch, stationPatch) {
  var allowed = DEFAULT_SETTINGS.map(function (r) { return r[0]; });
  var clean = {};
  Object.keys(patch || {}).forEach(function (k) { if (allowed.indexOf(k) >= 0 && k !== 'VIEW_KEY') clean[k] = patch[k]; });
  if (clean.provider && ['kakao', 'google', 'manual'].indexOf(clean.provider) < 0) delete clean.provider;
  saveSettings_(clean);
  if (stationPatch && stationPatch.length) {
    var sh = sheet_(SHEET.stations);
    var stations = getStations();
    stationPatch.forEach(function (p) {
      var st = findStation_(stations, p.name);
      if (!st) return;
      if (p.bufferMin != null && p.bufferMin !== '') sh.getRange(st.row, 4).setValue(+p.bufferMin);
      if (p.manualMin != null && p.manualMin !== '') sh.getRange(st.row, 5).setValue(+p.manualMin);
    });
  }
  return apiGetState();
}

/** 키 저장 (빈 값은 무시, 값은 화면에 돌려주지 않음) */
function apiSaveKeys(obj) {
  var props = PropertiesService.getScriptProperties();
  Object.keys(obj || {}).forEach(function (k) {
    if (KEY_NAMES.indexOf(k) >= 0 && String(obj[k] || '').trim()) props.setProperty(k, String(obj[k]).trim());
  });
  return apiGetState();
}

function apiSetHome(address) {
  var g = geocode_(address);
  saveSettings_({ home_address: address, home_lat: g.lat, home_lng: g.lng, home_label: g.label });
  return apiGetState();
}

/** 집 → 각 역 소요시간 비교 */
function apiCompareStations() {
  var s = getSettings();
  var stations = getStations();
  var home = home_(s);
  var target = new Date(Date.now() + 2 * 3600 * 1000);
  return stations.map(function (st) {
    try {
      var r = s.provider === 'google' ? routeGoogle_(home, st, target, s.home_address)
            : s.provider === 'kakao' ? routeKakao_(home, st)
            : { travelMin: st.manualMin, summary: '수동 설정' };
      if (s.provider !== 'manual') sheet_(SHEET.stations).getRange(st.row, 6).setValue(r.travelMin);
      return { name: st.name, travelMin: r.travelMin, summary: r.summary, bufferMin: st.bufferMin };
    } catch (e) {
      return { name: st.name, error: e.message };
    }
  });
}

function apiSaveTrip(trip) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var s = getSettings();
    var stations = getStations();
    var t = null;
    if (trip.id) t = readTrips_().filter(function (x) { return x.id === trip.id; })[0] || null;
    if (!t) t = { id: Utilities.getUuid().slice(0, 8), status: '예정', createdAt: stamp(new Date()), sent: '{}' };
    ['date', 'time', 'station', 'dest', 'train', 'memo', 'source', 'mode'].forEach(function (k) {
      if (trip[k] != null) t[k] = String(trip[k]).trim();
    });
    t.station = normStation(t.station);
    t.dest = normStation(t.dest || '');
    if (kst(t.date, t.time).getTime() < Date.now()) throw new Error('이미 출발한 열차예요 (' + t.date + ' ' + t.time + ')');
    if (!findStation_(stations, t.station)) throw new Error(t.station + '역은 역 목록에 없습니다. "역" 시트에 좌표와 함께 추가하세요.');
    recalcTrip_(t, s, stations);
    var sent = {};                              // 내용이 바뀌면 알림을 처음부터 다시
    var leave = parseStamp(t.leaveAt);
    if (Date.now() >= leave.getTime() - (+s.refresh_hours || 3) * 3600 * 1000) sent.refresh = stamp(new Date());
    t.sent = JSON.stringify(sent);
    writeTrip_(t);
    syncLiveTrigger_(s, new Date());
    return { state: apiGetState(), id: t.id };
  } finally {
    lock.releaseLock();
  }
}

function apiRecalc(id) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var t = readTrips_().filter(function (x) { return x.id === id; })[0];
    if (!t) throw new Error('여정을 찾을 수 없습니다');
    recalcTrip_(t, getSettings());
    writeTrip_(t);
    return apiGetState();
  } finally {
    lock.releaseLock();
  }
}

function apiDeleteTrip(id) {
  var sh = sheet_(SHEET.trips);
  var t = readTrips_().filter(function (x) { return x.id === id; })[0];
  if (t) { deleteCalendar_(t); sh.deleteRow(t._row); }
  return apiGetState();
}

function apiSearchTrains(date, depName, arrName) {
  var dep = tagoStationId_(depName);
  var arr = tagoStationId_(arrName);
  var j = tagoFetch_('GetStrtpntAlocFndTrainInfo', {
    depPlaceId: dep, arrPlaceId: arr, depPlandTime: String(date).replace(/-/g, ''), numOfRows: 300, pageNo: 1
  });
  return parseTagoTrains(j);
}

function apiParseTicket(text, imageB64, mime) {
  if (prop_('ANTHROPIC_API_KEY')) {
    return { via: 'claude', trips: claudeParse_(text, imageB64, mime) };
  }
  if (imageB64) throw new Error('캡처 이미지를 읽으려면 ANTHROPIC_API_KEY가 필요합니다. 문자 내용을 붙여넣으면 키 없이도 읽어 봅니다.');
  return { via: 'regex', trips: parseTicketText(text, fmt(new Date(), 'yyyy-MM-dd')) };
}

function apiTestNotify() {
  sendNtfy_(buildMessage('test', {}, {}), {});
  log_('', 'test', 'KTX 출발 알림 테스트', '전송');
  return '테스트 알림을 보냈습니다';
}

function apiInstallTriggers() {
  installTriggers();
  return apiGetState();
}


/* ================= 선호 버스 (v2) ================= */
/*
 * 경기 버스(예: 광명 200번)는 경기도 버스 API, 서울 시내버스는 서울 버스 API를 쓴다. 둘 다 공공데이터포털 같은 키(DATA_GO_KR_KEY).
 *  - 경기도_버스노선 조회(15080662)  busrouteservice/v2: 노선 검색·경유 정류소·요일별 첫막차·배차
 *  - 경기도_버스도착정보 조회(15080346) busarrivalservice/v2: 실시간 도착
 *  - 서울특별시_정류소정보조회(15000303)·노선정보조회(15000193)·버스도착정보조회(15000314)
 *  - (선택) 한국천문연구원_특일 정보(15012690): 공휴일 판단. 없으면 토·일만 구분
 */

var GG_ROUTE = 'https://apis.data.go.kr/6410000/busrouteservice/v2/';
var GG_ARR = 'https://apis.data.go.kr/6410000/busarrivalservice/v2/';
var SEOUL_BUS = 'http://ws.bus.go.kr/api/rest/';

function dataKey_() {
  var key = prop_('DATA_GO_KR_KEY');
  if (!key) throw new Error('DATA_GO_KR_KEY 없음 (공공데이터포털 인증키)');
  if (key.indexOf('%') >= 0) key = decodeURIComponent(key);
  return key;
}

function ggFetch_(base, op, params) {
  var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  return fetchJson_(base + op + '?serviceKey=' + encodeURIComponent(dataKey_()) + '&format=json&' + qs);
}

function seoulFetch_(path, params) {
  var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  return fetchJson_(SEOUL_BUS + path + '?serviceKey=' + encodeURIComponent(dataKey_()) + '&resultType=json&' + qs);
}

/* ---------- 저장 ---------- */

function readBuses_() {
  var sh = sheet_(SHEET.bus);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, BUS_COLS.length).getDisplayValues().map(function (r, i) {
    var b = { _row: i + 2 };
    BUS_COLS.forEach(function (c, j) { b[c[0]] = r[j]; });
    ['walkMin', 'rideMin', 'afterMin', 'safetyMin', 'staOrder', 'alightOrder', 'nStops'].forEach(function (k) { b[k] = b[k] === '' ? null : +b[k]; });
    b.info = safeJson_(b.info) || null;
    return b;
  }).filter(function (b) { return b.station; });
}

function writeBus_(b) {
  var sh = sheet_(SHEET.bus);
  var row = BUS_COLS.map(function (c) {
    var v = b[c[0]];
    if (c[0] === 'info') v = v ? JSON.stringify(v) : '';
    return v == null ? '' : String(v);
  });
  if (b._row) sh.getRange(b._row, 1, 1, row.length).setValues([row]);
  else { sh.appendRow(row); b._row = sh.getLastRow(); }
}

function busProfile_(station) {
  var n = normStation(station);
  return readBuses_().filter(function (b) { return normStation(b.station) === n; })[0] || null;
}

function busView_(b) {
  return { station: b.station, on: b.on !== 'N', src: b.src, route: b.route, arsId: b.arsId, stopName: b.stopName,
           alightName: b.alightName, walkMin: b.walkMin, rideMin: b.rideMin, afterMin: b.afterMin, safetyMin: b.safetyMin,
           stops: b.alightOrder && b.staOrder ? b.alightOrder - b.staOrder : null, info: b.info, dir: b.dir, updated: b.updated,
           learned: learnedAll_(b), nStops: b.nStops, rides: rideSummary_(b) };
}

/** 실측 승차 시간 요약 (설정 화면) */
function rideSummary_(b) {
  var all = rideSamples_(b, 90);
  return { wk: learnRide(all, 'wk', ''), we: learnRide(all, 'sun', ''), recent: all.slice(-6).reverse(), count: all.length,
           mine: all.filter(function (x) { return x.mine; }).slice(-5).reverse() };
}

function rideSamples_(b, days) {
  var sh = ss_().getSheetByName(SHEET.rideLog);
  if (!sh || sh.getLastRow() < 2) return [];
  var from = fmt(new Date(Date.now() - (days || 90) * 86400000), 'yyyy-MM-dd');
  return sh.getRange(2, 1, sh.getLastRow() - 1, 9).getDisplayValues()
    .filter(function (r) { return r[0] >= from && r[5] === String(b.route) && r[6] === String(b.arsId); })
    .map(function (r) { return { date: r[0], type: r[1], hm: r[2], off: r[3], min: +r[4], mine: r[8] }; });
}

/** 이 여정 시각에 쓸 승차 시간·여유 (실측 학습 반영) */
function rideFor_(b, type, dep, bufferMin) {
  var boardGuess = new Date(dep.getTime() - ((bufferMin || 0) + (b.rideMin || 30) + (b.afterMin || 0) + (b.safetyMin || 0)) * MIN_MS);
  return effectiveRide(b, learnRide(rideSamples_(b, 90), type, fmt(boardGuess, 'HH:mm')));
}

/* ---------- 노선 찾기 ---------- */

/**
 * 정류장 번호(5자리) + 버스 번호로 노선 후보 찾기. 경기 → 서울 순.
 * 반환: [{src, route, routeId, region, routeType, turnSeq, boardSeq(번호가 맞는 정류장 순번, 없으면 null),
 *         stops:[{seq, id, no, name, lat, lng}] 전체 경유 정류장}]
 * 정류장 번호가 노선 목록에 없으면(boardSeq null) 화면에서 승차 정류장을 직접 고르게 한다.
 */
function apiBusFind(arsId, routeName) {
  arsId = String(arsId || '').replace(/\D/g, '');
  routeName = String(routeName || '').trim();
  if (!routeName) throw new Error('버스 번호를 넣어 주세요');
  var out = [], errs = [];
  try { out = out.concat(findGg_(arsId, routeName)); } catch (e) { errs.push('경기: ' + e.message); }
  var matched = out.some(function (c) { return c.boardSeq != null; });
  if (matched) out = out.filter(function (c) { return c.boardSeq != null; });
  if (!matched && arsId) { try { out = findSeoul_(arsId, routeName).concat(out); } catch (e2) { errs.push('서울: ' + e2.message); } }
  if (!out.length) throw new Error('노선을 찾지 못했어요. 버스 번호를 확인하세요.' + (errs.length ? ' (' + errs.join(' / ') + ')' : ''));
  out.sort(function (a, b) { return (a.boardSeq == null) - (b.boardSeq == null); });
  return out;
}

function sameNo_(a, b) { return !!a && !!b && String(a).replace(/\D/g, '').replace(/^0+/, '') === String(b).replace(/\D/g, '').replace(/^0+/, ''); }

function findGg_(arsId, routeName) {
  var list = asList_(ggBody(ggFetch_(GG_ROUTE, 'getBusRouteListv2', { keyword: routeName })).busRouteList)
    .filter(function (r) { return String(r.routeName).replace(/\s/g, '') === routeName.replace(/\s/g, ''); })
    .slice(0, 8);
  return list.map(function (r) {
    var sts = asList_(ggBody(ggFetch_(GG_ROUTE, 'getBusRouteStationListv2', { routeId: r.routeId })).busRouteStationList);
    var turnSeq = 0, boardSeq = null;
    sts.forEach(function (x) {
      if (x.turnYn === 'Y') turnSeq = +x.stationSeq;
      if (boardSeq == null && sameNo_(x.mobileNo, arsId)) boardSeq = +x.stationSeq;
    });
    return {
      src: 'gg', route: String(r.routeName), routeId: String(r.routeId), region: String(r.regionName || ''),
      routeType: String(r.routeTypeName || ''), turnSeq: turnSeq, boardSeq: boardSeq,
      nStops: sts.length,
      // 순환 노선은 종점 뒤 다시 1번부터 돎 → 다음 바퀴 앞 정류장 3개도 하차 후보 (예: 200번 KTX광명역5번출구)
      stops: sts.map(function (y) { return { seq: +y.stationSeq, id: String(y.stationId), no: String(y.mobileNo || ''), name: String(y.stationName), lat: +y.y, lng: +y.x }; })
        .concat(sts.slice(0, 3).map(function (y) { return { seq: sts.length + (+y.stationSeq), id: String(y.stationId), no: String(y.mobileNo || ''), name: String(y.stationName) + ' (다음 바퀴)', lat: +y.y, lng: +y.x, wrap: true }; }))
    };
  });
}

function findSeoul_(arsId, routeName) {
  var items = seoulItems(seoulFetch_('stationinfo/getStationByUid', { arsId: arsId }))
    .filter(function (x) { return String(x.rtNm) === routeName; });
  return items.map(function (x) {
    var sts = seoulItems(seoulFetch_('busRouteInfo/getStaionByRoute', { busRouteId: x.busRouteId }));
    return {
      src: 'seoul', route: routeName, routeId: String(x.busRouteId), region: '서울', routeType: '', turnSeq: 0, boardSeq: +x.staOrd,
      stops: sts.map(function (y) { return { seq: +y.seq, id: String(y.station), no: String(y.arsId || ''), name: String(y.stationNm), lat: +y.gpsY, lng: +y.gpsX }; })
    };
  });
}

/** 요일별 첫차·막차·배차 받아오기 */
function fetchRouteInfo_(b) {
  if (b.src === 'gg') return parseGgRouteInfo(ggFetch_(GG_ROUTE, 'getBusRouteInfoItemv2', { routeId: b.routeId }), b.dir);
  return parseSeoulRouteInfo(seoulFetch_('busRouteInfo/getRouteInfo', { busRouteId: b.routeId }));
}

/** 후보 하나를 역의 선호 버스로 저장 (cand: apiBusFind 결과 + station, alightOrder, alightName, 분 값) */
function apiBusSave(p) {
  var b = busProfile_(p.station) || {};
  if (p.routeId) {
    ['src', 'route', 'routeId', 'stationId', 'staOrder', 'stopName', 'alightOrder', 'alightName', 'nStops'].forEach(function (k) { if (p[k] != null) b[k] = p[k]; });
    b.arsId = String(p.arsId || b.arsId || '');
    b.dir = p.turnSeq && +p.staOrder > +p.turnSeq ? 'down' : 'up';
  }
  b.station = normStation(p.station);
  ['walkMin', 'rideMin', 'afterMin', 'safetyMin'].forEach(function (k) { if (p[k] != null && p[k] !== '') b[k] = Math.max(0, Math.round(+p[k])); });
  if (b.walkMin == null) b.walkMin = 5;
  if (b.rideMin == null) b.rideMin = b.alightOrder && b.staOrder ? Math.round((b.alightOrder - b.staOrder) * 1.5) : 30;
  if (b.afterMin == null) b.afterMin = 5;
  if (b.safetyMin == null) b.safetyMin = 10;
  if (p.on != null) b.on = p.on ? 'Y' : 'N';
  if (!b.on) b.on = 'Y';
  if (!b.routeId) throw new Error('노선을 먼저 찾아 주세요');
  try { b.info = fetchRouteInfo_(b); } catch (e) { if (!b.info) b.info = null; }
  b.updated = stamp(new Date());
  writeBus_(b);
  // 이 역의 예정 여정 중 버스 방식인 것은 다시 계산
  var s = getSettings(), stations = getStations();
  readTrips_().filter(function (t) { return t.status === '예정' && t.mode === 'bus' && normStation(t.station) === b.station; })
    .forEach(function (t) { try { recalcTrip_(t, s, stations); writeTrip_(t); } catch (e) { log_(t.id, 'error', '', e.message); } });
  return apiGetState();
}

function apiBusDelete(station) {
  var b = busProfile_(station);
  if (b) sheet_(SHEET.bus).deleteRow(b._row);
  return apiGetState();
}

/* ---------- 공휴일 ---------- */

/** 그 달 공휴일 목록 (특일 정보 API, 6시간 캐시). 실패하면 빈 목록 */
function holidays_(dateStr) {
  var ym = String(dateStr).slice(0, 7);
  var cache = CacheService.getScriptCache();
  var hit = cache.get('hol_' + ym);
  if (hit != null) return hit ? hit.split(',') : [];
  var list = [];
  try {
    var j = fetchJson_('https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo?serviceKey=' +
      encodeURIComponent(dataKey_()) + '&_type=json&numOfRows=50&solYear=' + ym.slice(0, 4) + '&solMonth=' + ym.slice(5, 7));
    tagoItems(j).forEach(function (it) {
      if (String(it.isHoliday) === 'Y') { var d = String(it.locdate); list.push(d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8)); }
    });
  } catch (e) { list = []; }
  cache.put('hol_' + ym, list.join(','), 6 * 3600);
  return list;
}

/* ---------- 계획 ---------- */

/** 기록에서 배운 요일별 시간표 (최근 10주) */
function learnedAll_(b) {
  var recs = busRecords_(b, 70);
  var out = {};
  ['wk', 'sat', 'sun', 'hol'].forEach(function (k) { out[k] = learnTimetable(recs, k, 2); });
  out.count = recs.length;
  return out;
}

function busRecords_(b, days) {
  var sh = sheet_(SHEET.busLog);
  if (sh.getLastRow() < 2) return [];
  var from = fmt(new Date(Date.now() - (days || 70) * 86400000), 'yyyy-MM-dd');
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues()
    .filter(function (r) { return r[0] >= from && r[3] === b.route && r[4] === String(b.arsId); })
    .map(function (r) { return { date: r[0], type: r[1], hm: r[2] }; });
}

function recalcBus_(t, s, st, b) {
  var dep = kst(t.date, t.time);
  var type = dayTypeOf(t.date, holidays_(t.date));
  if (!b.info) { try { b.info = fetchRouteInfo_(b); writeBus_(b); } catch (e) { /* 저장된 값 없음 */ } }
  var day = (b.info && b.info[type]) || {};
  var learned = learnTimetable(busRecords_(b, 70), type, 2);
  var er = rideFor_(b, type, dep, st.bufferMin);
  var plan = busPlan({
    trainDepart: dep, stationBufferMin: st.bufferMin, walkToStopMin: b.walkMin, rideMin: er.ride, walkAfterMin: b.afterMin,
    busSafetyMin: er.safety, gapMin: day.maxGap || 20, learned: learned, roundMin: +s.round_min || 1
  });
  t.provider = 'bus';
  t.travelMin = plan.travelMin;
  t.safetyMin = plan.safetyMin;
  t.arriveBy = stamp(plan.arriveBy);
  t.leaveAt = stamp(plan.leaveAt);
  t.latestAt = stamp(plan.latestAt);
  t.routeSummary = '도보 ' + b.walkMin + '분 → ' + b.route + '번(' + b.stopName + '→' + (b.alightName || '?') + ') 약 ' + er.ride + '분' + (er.src === 'learned' ? '(실측)' : '') + ' → 도보 ' + b.afterMin + '분';
  t.calcAt = stamp(new Date());
  var gapTxt = day.maxGap ? (day.minGap && day.minGap !== day.maxGap ? day.minGap + '~' + day.maxGap : day.maxGap) + '분' : '정보 없음';
  t.note = plan.warn || '';
  t.busInfo = JSON.stringify({
    route: b.route, stop: b.stopName, arsId: b.arsId, alight: b.alightName, type: type, typeName: DAY_TYPE_NAMES[type],
    gap: gapTxt, first: day.first || '', last: day.last || '', from: b.info ? (b.dir === 'down' ? b.info.turn : b.info.start) : '',
    method: plan.method, boardFrom: fmt(plan.boardFrom, 'HH:mm'), boardBy: fmt(plan.boardBy, 'HH:mm'),
    walk: b.walkMin, ride: er.ride, rideSrc: er.src, rideN: er.n, rideScope: er.scope, safety: er.safety, after: b.afterMin,
    learned: learned.map(function (x) { return x.hm; }),
    noWeekend: !!(b.info && b.info.noWeekend)
  });
  return t;
}

/** 요일 구분별 운행 정보 + 학습 시간표 (설정 화면 '버스 시간 보기') */
function apiBusTimetable(station, type) {
  var b = busProfile_(station);
  if (!b) throw new Error('선호 버스가 없습니다');
  try { b.info = fetchRouteInfo_(b); writeBus_(b); } catch (e) { /* 저장된 값 사용 */ }
  var recs = busRecords_(b, 70);
  return { station: b.station, route: b.route, stopName: b.stopName, info: b.info, type: type,
           learned: learnTimetable(recs, type, 2), raw: recs.filter(function (r) { return r.type === type; }).slice(-60) };
}

/* ---------- 실시간 ---------- */

function busArrivals_(b) {
  if (b.src === 'gg') return parseGgArrival(ggFetch_(GG_ARR, 'getBusArrivalItemv2', { stationId: b.stationId, routeId: b.routeId, staOrder: b.staOrder }));
  return parseSeoulArrival(seoulFetch_('arrive/getArrInfoByRoute', { stId: b.stationId, busRouteId: b.routeId, ord: b.staOrder }));
}

/** 화면의 '실시간 도착' 버튼: 여정 id가 있으면 그 여정 기준 판단까지 */
function apiBusLive(station, tripId) {
  var b = busProfile_(station);
  if (!b) throw new Error('선호 버스가 없습니다');
  var arr = busArrivals_(b);
  var now = Date.now();
  recordArrivals_(b, arr.buses, new Date(now));
  var out = { route: b.route, stop: b.stopName, flag: arr.flag,
              buses: arr.buses.map(function (x) { return { min: Math.round(x.sec / 60), at: fmt(new Date(now + x.sec * 1000), 'HH:mm'), stops: x.stops, plate: x.plate }; }) };
  if (tripId) {
    var t = readTrips_().filter(function (x) { return x.id === tripId; })[0];
    if (t && now >= parseStamp(t.leaveAt).getTime() - 2 * 3600 * 1000) {   // 출발 2시간 전부터만 판단
      var dep0 = kst(t.date, t.time), er0 = rideFor_(b, dayTypeOf(t.date, holidays_(t.date)), dep0, (findStation_(getStations(), t.station) || {}).bufferMin);
      var pick = pickLiveBus({ now: now, buses: arr.buses, walkToStopMin: b.walkMin, rideMin: er0.ride, walkAfterMin: b.afterMin,
                               busSafetyMin: er0.safety, arriveBy: parseStamp(t.arriveBy).getTime() });
      out.status = pick.status;
      if (pick.status === 'go') { out.leaveHM = fmt(new Date(pick.leaveAt), 'HH:mm'); out.minutesToLeave = pick.minutesToLeave; out.busHM = fmt(new Date(pick.busAt), 'HH:mm'); }
    }
  }
  return out;
}

/** 실시간 확인이 필요한 여정이 있으면 1분 트리거(liveTick)를 켜고, 없으면 끈다 */
function syncLiveTrigger_(s, now) {
  var lead = (+s.live_lead_min || 30) * MIN_MS;
  var need = readTrips_().some(function (t) {
    if (t.status === '취소' || t.mode !== 'bus' || !t.leaveAt) return false;
    var leave = parseStamp(t.leaveAt).getTime(), dep = kst(t.date, t.time).getTime();
    return now.getTime() >= leave - lead - 6 * MIN_MS && now.getTime() < dep + 15 * MIN_MS;
  });
  var has = ScriptApp.getProjectTriggers().filter(function (x) { return x.getHandlerFunction() === 'liveTick'; });
  if (need && !has.length) ScriptApp.newTrigger('liveTick').timeBased().everyMinutes(1).create();
  if (!need) has.forEach(function (x) { ScriptApp.deleteTrigger(x); });
}

/** 1분마다(출발 전후에만): 실시간 도착을 보고 '지금 나가세요' */
function liveTick() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var s = getSettings(), stations = getStations(), now = new Date(), lead = (+s.live_lead_min || 30) * MIN_MS;
    var trips = readTrips_();
    // 실제 승차 시간 학습: 출발 전후(열차 출발 15분 뒤까지) 버스 위치를 1분마다 따라감
    var tracked = {};
    trips.forEach(function (t) {
      if (t.mode !== 'bus' || !t.leaveAt || t.status === '취소') return;
      var pl = parseStamp(t.leaveAt).getTime(), dp = kst(t.date, t.time).getTime();
      if (now.getTime() < pl - lead || now.getTime() >= dp + 15 * MIN_MS) return;
      var bb = busProfile_(t.station);
      if (bb && bb.on !== 'N' && bb.src === 'gg' && !tracked[bb.station]) {
        tracked[bb.station] = 1;
        try { trackBus_(bb, now); } catch (e) { log_(t.id, 'track', '', e.message); }
      }
    });
    trips = readTrips_();
    trips.forEach(function (t) {
      if (t.status !== '예정' || t.mode !== 'bus' || !t.leaveAt) return;
      var planLeave = parseStamp(t.leaveAt).getTime(), dep = kst(t.date, t.time).getTime();
      if (now.getTime() < planLeave - lead || now.getTime() >= dep) return;
      var sent = safeJson_(t.sent || '{}') || {};
      if (sent.go) return;                                   // 이미 '지금 나가세요'를 보냄
      var b = busProfile_(t.station);
      if (!b || b.on === 'N') return;
      var er = rideFor_(b, dayTypeOf(t.date, holidays_(t.date)), new Date(dep), (findStation_(stations, t.station) || {}).bufferMin);
      var st = findStation_(stations, t.station);
      var arriveBy = parseStamp(t.arriveBy).getTime();
      var arr;
      try { arr = busArrivals_(b); } catch (e) { sent.liveErr = (sent.liveErr || 0) + 1; t.sent = JSON.stringify(sent); writeTrip_(t); return; }
      if (b.src !== 'gg') recordArrivals_(b, arr.buses, now);
      sent.live = sent.live || stamp(now);
      var pick = pickLiveBus({ now: now.getTime(), buses: arr.buses, walkToStopMin: b.walkMin, rideMin: er.ride,
                               walkAfterMin: b.afterMin, busSafetyMin: er.safety, arriveBy: arriveBy });
      var link = kakaoMapLink(home_(s), st);
      var base = { route: b.route, stop: b.stopName };
      if (pick.status === 'go') {
        var leaveHM = fmt(new Date(pick.leaveAt), 'HH:mm');
        if (pick.minutesToLeave <= 1) {
          var nxt = pick.others.filter(function (x) { return x.busAt > pick.busAt; })[0];
          var msg = buildMessage('live', t, { route: b.route, stop: b.stopName, busMin: Math.max(0, Math.round((pick.busAt - now.getTime()) / MIN_MS)),
            stops: pick.bus.stops, arriveHM: fmt(new Date(pick.busAt + (er.ride + b.afterMin) * MIN_MS), 'HH:mm'),
            next: nxt ? fmt(new Date(nxt.busAt), 'HH:mm') + (nxt.ok ? '' : ' (열차엔 늦음)') : '' });
          safeSend_(t, s, msg, link, 'live');
          sent.go = stamp(now);
          sent.goPlate = pick.bus.plate || '';             // 이 차를 따라가 실제 승차·하차 시각을 '내 여정'으로 기록
        } else if (!sent.livePlan || Math.abs(hm2min_(sent.livePlan) - hm2min_(leaveHM)) >= 3) {
          safeSend_(t, s, buildMessage('livePlan', t, Object.assign({ leaveHM: leaveHM, busHM: fmt(new Date(pick.busAt), 'HH:mm'), stops: pick.bus.stops }, base)), link, 'livePlan');
          sent.livePlan = leaveHM;
        }
      } else if ((pick.status === 'missed' || pick.status === 'late') && !sent.busLate && now.getTime() >= planLeave - 5 * MIN_MS) {
        safeSend_(t, s, buildMessage('busLate', t, Object.assign({ reason: pick.status === 'missed' ? '타야 할 버스가 이미 가까이 왔어요(걸어서 못 맞춤).' : '다가오는 버스가 모두 열차 시각에 늦어요.' }, base)), link, 'busLate');
        sent.busLate = stamp(now);
      } else if (pick.status === 'none' && !sent.go && now.getTime() >= parseStamp(t.latestAt).getTime() && !sent.noBus) {
        safeSend_(t, s, buildMessage('alert', t, { off: 0 }), link, 'alert0-nobus');   // 실시간 정보가 없으면 계획대로
        sent.noBus = stamp(now);
      }
      t.sent = JSON.stringify(sent);
      writeTrip_(t);
    });
    syncLiveTrigger_(s, now);
  } finally {
    lock.releaseLock();
  }
}

function safeSend_(t, s, msg, link, kind) {
  try {
    sendNtfy_(msg, { settings: s, click: link, sequenceId: 'ktx-' + t.id });
    log_(t.id, kind, msg.title, '전송');
  } catch (e) { log_(t.id, kind, msg.title, '실패: ' + e.message); }
}

/* ---------- 도착 기록 (시간표 학습) ---------- */

/** 곧 도착(6분 이내)하는 버스를 기록. 같은 차량을 20분 안에 다시 보면 더 가까운 예측으로 덮어씀 */
function recordArrivals_(b, buses, now, passed) {
  var near = (buses || []).filter(function (x) { return passed || x.sec <= 360; });
  if (!near.length) return;
  var sh = sheet_(SHEET.busLog);
  var last = sh.getLastRow();
  var tail = last >= 2 ? sh.getRange(Math.max(2, last - 29), 1, Math.min(30, last - 1), 7).getDisplayValues() : [];
  var date = fmt(now, 'yyyy-MM-dd'), type = dayTypeOf(date, holidays_(date));
  near.forEach(function (x) {
    var at = new Date(now.getTime() + x.sec * 1000);
    var hm = fmt(at, 'HH:mm');
    var row = [date, type, hm, b.route, String(b.arsId), x.plate || '', stamp(now)];
    var idx = -1;
    tail.forEach(function (r, i) {
      var close = r[0] === date && r[3] === b.route && r[4] === String(b.arsId) && Math.abs(hm2min_(r[2]) - hm2min_(hm)) <= 20 &&
        ((x.plate && r[5] === x.plate) || (!x.plate && Math.abs(hm2min_(r[2]) - hm2min_(hm)) <= 4));
      if (close) idx = i;
    });
    if (idx >= 0) sh.getRange(last - tail.length + 1 + idx, 1, 1, 7).setValues([row]);
    else { sh.appendRow(row); tail.push(row); last++; }
  });
}

/** 5분 트리거에서: 설정한 요일·시간대에 선호 버스 도착을 기록 */
function busLogTick_(s, now) {
  var mode = String(s.bus_log || 'weekend');
  if (mode === 'off') return;
  var hrs = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(s.bus_log_hours || '06-23')) || [0, 6, 23];
  var H = kstParts_(now).H;
  if (H < +hrs[1] || H >= +hrs[2]) return;
  var date = fmt(now, 'yyyy-MM-dd'), type = dayTypeOf(date, holidays_(date));
  if (mode === 'weekend' && type === 'wk') return;
  readBuses_().filter(function (b) { return b.on !== 'N'; }).forEach(function (b) {
    try {
      var tracked = false;
      if (b.src === 'gg') {                                  // 경기: 위치 한 번으로 정류장 통과 + 승차 시간까지
        try { trackBus_(b, now); tracked = true; } catch (e1) { /* 위치 API 미신청 등 → 도착정보로 대신 */ }
      }
      if (!tracked) recordArrivals_(b, busArrivals_(b).buses, now);
    } catch (e) { /* 다음 회차에 다시 */ }
  });
}


/* ---------- 버스 위치 따라가기 (실측 학습, v2.1) ---------- */

var GG_LOC = 'https://apis.data.go.kr/6410000/buslocationservice/v2/';

/**
 * 노선의 모든 차량 위치를 받아 승차 정류장 통과(→ 버스기록)와 하차 정류장까지 걸린 시간(→ 승차기록)을 남긴다.
 * 내 여정에서 '지금 나가세요'로 고른 차(goPlate)면 그 여정에 실제 승차·하차 시각과 열차까지 남은 분을 적는다.
 */
function trackBus_(b, now) {
  var list = asList_(ggBody(ggFetch_(GG_LOC, 'getBusLocationListv2', { routeId: b.routeId })).busLocationList)
    .map(function (x) { return { plate: String(x.plateNo || x.vehId || ''), seq: x.stationSeq }; });
  var cache = CacheService.getScriptCache(), ck = 'trk_' + b.routeId + '_' + b.staOrder;
  var state = safeJson_(cache.get(ck) || 'null');
  var r = trackStep(state, list, now.getTime(), { boardSeq: +b.staOrder, alightSeq: +b.alightOrder || 0, n: +b.nStops || 0 });
  cache.put(ck, JSON.stringify(r.state), 6 * 3600);
  r.passes.forEach(function (x) { appendStopPass_(b, new Date(x.t), x.plate, now); });
  if (!r.rides.length) return r;
  var sh = sheet_(SHEET.rideLog), trips = readTrips_();
  r.rides.forEach(function (x) {
    var bt = new Date(x.boardT), at = new Date(x.alightT), date = fmt(bt, 'yyyy-MM-dd');
    var mine = '';
    trips.forEach(function (t) {
      var sent = safeJson_(t.sent || '{}') || {};
      if (t.mode !== 'bus' || t.date !== date || !sent.goPlate || sent.goPlate !== x.plate || sent.actual) return;
      var dep = kst(t.date, t.time);
      sent.actual = { board: fmt(bt, 'HH:mm'), alight: fmt(at, 'HH:mm'), ride: x.min,
                      slack: Math.round((dep.getTime() - at.getTime()) / MIN_MS) - (+b.afterMin || 0) };   // 역 도착 뒤 열차까지 남은 분(도보 뺌)
      t.sent = JSON.stringify(sent); writeTrip_(t); mine = t.id;
    });
    sh.appendRow([date, dayTypeOf(date, holidays_(date)), fmt(bt, 'HH:mm'), fmt(at, 'HH:mm'), String(x.min), String(b.route), String(b.arsId), x.plate, mine]);
  });
  return r;
}

/** 승차 정류장 통과 시각을 버스기록에 (같은 차 20분 안 중복은 덮어씀) */
function appendStopPass_(b, at, plate, now) {
  recordArrivals_(b, [{ sec: Math.round((at.getTime() - now.getTime()) / 1000), plate: plate }], now, true);
}
