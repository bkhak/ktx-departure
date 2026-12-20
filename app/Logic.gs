/**
 * Logic.gs — 계산·파싱 전용 순수 함수 (Apps Script 서비스 호출 없음)
 * 시간은 모두 한국 표준시(KST, UTC+9) 기준. 한국은 서머타임이 없어 고정 오프셋으로 계산한다.
 */

var KST_OFFSET_MS = 9 * 3600 * 1000;
var MIN_MS = 60 * 1000;

/* ---------- 시간 도우미 ---------- */

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

/** 'yyyy-MM-dd' + 'HH:mm' (KST) → Date */
function kst(dateStr, timeStr) {
  var dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(dateStr || '').trim());
  var tm = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim());
  if (!dm || !tm) throw new Error('날짜/시각 형식 오류: ' + dateStr + ' ' + timeStr);
  var iso = dm[1] + '-' + pad2_(+dm[2]) + '-' + pad2_(+dm[3]) + 'T' + pad2_(+tm[1]) + ':' + tm[2] + ':00+09:00';
  return new Date(iso);
}

/** 'yyyy-MM-dd HH:mm' (KST) → Date, 빈 값이면 null */
function parseStamp(s) {
  if (!s) return null;
  var p = String(s).trim().split(/\s+/);
  if (p.length < 2) return null;
  return kst(p[0], p[1]);
}

function kstParts_(d) {
  var t = new Date(d.getTime() + KST_OFFSET_MS);
  return { y: t.getUTCFullYear(), M: t.getUTCMonth() + 1, d: t.getUTCDate(),
           H: t.getUTCHours(), m: t.getUTCMinutes(), w: t.getUTCDay() };
}

/** KST 기준 포맷. 토큰: yyyy MM dd HH mm M d E(요일) */
function fmt(d, pattern) {
  if (!d) return '';
  var x = kstParts_(d);
  return pattern.replace(/yyyy|MM|dd|HH|mm|M|d|E/g, function (tok) {
    switch (tok) {
      case 'yyyy': return String(x.y);
      case 'MM': return pad2_(x.M);
      case 'dd': return pad2_(x.d);
      case 'HH': return pad2_(x.H);
      case 'mm': return pad2_(x.m);
      case 'M': return String(x.M);
      case 'd': return String(x.d);
      case 'E': return '일월화수목금토'.charAt(x.w);
    }
    return tok;
  });
}

function stamp(d) { return fmt(d, 'yyyy-MM-dd HH:mm'); }

function floorToMinutes_(ms, step) {
  var s = Math.max(1, step || 1) * MIN_MS;
  return Math.floor(ms / s) * s;
}

/** 'HH:mm' → 하루 중 분 */
function hm2min_(s) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}

/* ---------- 출발 시각 계산 ---------- */

/**
 * @param {Object} o
 *  trainDepart: Date        열차 출발 시각
 *  travelMin: number        집→역 대중교통 소요(분)
 *  stationBufferMin: number 역 도착 후 승강장까지 여유(분)
 *  safetyFixedMin: number   추가 안전 여유(분)
 *  safetyPct: number        소요시간 비례 안전 여유(%)
 *  roundMin: number         출발 권장 시각 내림 단위(분)
 *  minBoardMin: number      '마지노선' 계산 시 역 도착 최소 여유(분)
 *  providerLeaveAt: Date?   시각 반영 경로(구글)가 준 출발 시각. 이미 (역 도착 목표 - 고정 여유)에 맞춰 조회된 값
 */
function computePlan(o) {
  var dep = o.trainDepart.getTime();
  var travel = Math.max(0, Math.round(o.travelMin || 0));
  var buffer = Math.max(0, o.stationBufferMin || 0);
  var fixed = Math.max(0, o.safetyFixedMin || 0);
  var pct = Math.max(0, o.safetyPct || 0);
  var pctMin = Math.round(travel * pct / 100);
  var arriveBy = dep - buffer * MIN_MS;
  var leave;
  if (o.providerLeaveAt) {
    leave = o.providerLeaveAt.getTime() - pctMin * MIN_MS;
  } else {
    leave = arriveBy - (travel + fixed + pctMin) * MIN_MS;
  }
  leave = floorToMinutes_(leave, o.roundMin || 1);
  var latest = floorToMinutes_(dep - ((o.minBoardMin || 5) + travel) * MIN_MS, 1);
  return {
    arriveBy: new Date(arriveBy),
    leaveAt: new Date(leave),
    latestAt: new Date(latest),
    safetyMin: fixed + pctMin,
    totalMin: Math.round((dep - leave) / MIN_MS)
  };
}

/** 첫차 이전 출발인지 (KST 00:00 ~ firstTransit 사이) */
function isBeforeFirstTransit(leaveAt, firstTransit) {
  var lim = hm2min_(firstTransit);
  if (lim == null) return false;
  var x = kstParts_(leaveAt);
  var mins = x.H * 60 + x.m;
  return mins < lim;
}

/* ---------- 알림 일정 ---------- */

function parseOffsets(s) {
  var arr = String(s == null ? '' : s).split(/[,\s]+/)
    .map(function (v) { return parseInt(v, 10); })
    .filter(function (v) { return !isNaN(v) && v >= 0 && v <= 600; });
  var uniq = [];
  arr.forEach(function (v) { if (uniq.indexOf(v) < 0) uniq.push(v); });
  return uniq.sort(function (a, b) { return b - a; });
}

/**
 * 여정 하나의 알림 일정
 * @return [{key, kind:'eve'|'alert', off, at:Date}]
 */
function buildSchedule(trip, settings) {
  var out = [];
  var leave = parseStamp(trip.leaveAt);
  if (!leave) return out;
  var eve = settings.eve_time ? String(settings.eve_time).trim() : '';
  if (hm2min_(eve) != null) {
    var dayBefore = new Date(kst(trip.date, '12:00').getTime() - 24 * 3600 * 1000);
    var eveAt = kst(fmt(dayBefore, 'yyyy-MM-dd'), eve);
    if (eveAt.getTime() < leave.getTime() - 3 * 3600 * 1000) {
      out.push({ key: 'eve', kind: 'eve', off: null, at: eveAt });
    }
  }
  parseOffsets(settings.alert_offsets).forEach(function (off) {
    out.push({ key: 'a' + off, kind: 'alert', off: off, at: new Date(leave.getTime() - off * MIN_MS) });
  });
  return out;
}

/**
 * 지금 보내야 할 알림 고르기
 * 트리거가 5분 간격이므로 LOOKAHEAD 안에 드는 알림은 ntfy 예약 전송(deliverAt)으로 정확한 시각에 맞춘다.
 * @return [{item, deliverAt:Date|null, skip:boolean}]
 */
function dueAlerts(trip, settings, now, sent) {
  var LOOKAHEAD = 6 * MIN_MS;
  var GRACE_ALERT = 15 * MIN_MS;
  var GRACE_EVE = 3 * 3600 * 1000;
  var t = now.getTime();
  var res = [];
  buildSchedule(trip, settings).forEach(function (it) {
    if (sent && sent[it.key]) return;
    var at = it.at.getTime();
    var grace = it.kind === 'eve' ? GRACE_EVE : GRACE_ALERT;
    if (t > at + grace) { res.push({ item: it, deliverAt: null, skip: true }); return; }
    if (t >= at - LOOKAHEAD) {
      res.push({ item: it, deliverAt: (at - t > 15000) ? it.at : null, skip: false });
    }
  });
  // 이미 지난 출발 알림이 여러 개면 가장 최근 것 하나만 보내고 나머지는 건너뛴다
  var overdue = res.filter(function (r) { return !r.skip && r.item.kind === 'alert' && r.deliverAt === null; });
  overdue.slice(0, -1).forEach(function (r) { r.skip = true; });
  return res;
}

/* ---------- 알림 문구 ---------- */

function tripLabel(t) {
  return (t.train ? t.train + ' ' : '') + t.station + '역 ' + t.time + (t.dest ? ' → ' + t.dest : '');
}

function buildMessage(kind, t, extra) {
  extra = extra || {};
  var leave = parseStamp(t.leaveAt);
  var leaveHM = leave ? fmt(leave, 'HH:mm') : '--:--';
  var early = extra.early ? '\n⚠ 대중교통 첫차 전일 수 있어요. 택시·자가용도 고려하세요.' : '';
  var route = t.routeSummary ? '\n' + t.routeSummary : '';
  if (kind === 'eve') {
    return {
      title: '내일 ' + t.station + '역 ' + t.time + ' 열차',
      body: fmt(kst(t.date, t.time), 'M/d(E)') + ' ' + tripLabel(t) + '\n집에서 ' + leaveHM +
            ' 출발 권장 (역까지 약 ' + t.travelMin + '분)' + early,
      priority: 3, tags: ['bullettrain_side']
    };
  }
  if (kind === 'alert') {
    var off = extra.remain != null ? Math.max(0, extra.remain) : (extra.off || 0);
    return {
      title: off > 0 ? off + '분 뒤 집에서 출발 (' + leaveHM + ')' : '지금 출발하세요 · ' + leaveHM,
      body: tripLabel(t) + ' · 역까지 약 ' + t.travelMin + '분' + route + early,
      priority: off === 0 ? 5 : (off <= 10 ? 4 : 3),
      tags: off === 0 ? ['house', 'bullettrain_side'] : ['bullettrain_side']
    };
  }
  if (kind === 'change') {
    return {
      title: '출발 시각 변경 ' + extra.oldHM + ' → ' + leaveHM,
      body: tripLabel(t) + '\n경로 재계산: 역까지 약 ' + t.travelMin + '분' + route + early,
      priority: 4, tags: ['warning']
    };
  }
  if (kind === 'live') {        // 실시간 버스 기준 '지금 나가세요'
    return {
      title: '지금 나가세요 · ' + extra.route + '번 ' + extra.busMin + '분 뒤 도착',
      body: extra.stop + ' 정류장' + (extra.stops != null ? ' · ' + extra.stops + '정거장 전' : '') + '\n' + tripLabel(t) +
            '\n역 도착 예상 ' + extra.arriveHM + (extra.next ? '\n다음 버스 ' + extra.next : ''),
      priority: 5, tags: ['bus', 'house']
    };
  }
  if (kind === 'livePlan') {    // 실시간 확인 결과 미리 안내
    return {
      title: extra.route + '번 실시간: ' + extra.leaveHM + '에 나가세요',
      body: extra.stop + ' 정류장에 ' + extra.busHM + '쯤 도착 예정 (' + (extra.stops != null ? extra.stops + '정거장 전' : '운행 중') + ')\n' + tripLabel(t),
      priority: 4, tags: ['bus']
    };
  }
  if (kind === 'busLate') {
    return {
      title: extra.route + '번으로는 늦을 수 있어요',
      body: extra.reason + '\n' + tripLabel(t) + '\n지하철·택시 경로를 확인하세요.',
      priority: 5, tags: ['warning', 'bus']
    };
  }
  return { title: 'KTX 출발 알림 테스트', body: '알림이 잘 도착했어요.', priority: 3, tags: ['white_check_mark'] };
}

/* ---------- 지도 링크 ---------- */

function kakaoMapLink(home, st) {
  if (!home || home.lat == null || home.lng == null || !st) return '';
  return 'https://map.kakao.com/link/by/traffic/' + encodeURIComponent('집') + ',' + home.lat + ',' + home.lng +
         '/' + encodeURIComponent(st.name + '역') + ',' + st.lat + ',' + st.lng;
}

/* ---------- 경로 응답 요약 ---------- */

function uniq_(arr) {
  var o = [];
  arr.forEach(function (v) { if (v && o.indexOf(v) < 0) o.push(v); });
  return o;
}

/** 카카오 대중교통 경로 응답 → 가장 빠른 경로 요약 */
function summarizeKakao(json) {
  if (!json || json.status !== 'OK' || !json.routes || !json.routes.length) {
    throw new Error('카카오 경로 없음 (' + (json && json.status) + ')');
  }
  var best = json.routes.slice().sort(function (a, b) {
    return a.properties.totalTime - b.properties.totalTime;
  })[0];
  var steps = best.steps || [];
  var parts = [];
  steps.forEach(function (st, i) {
    var p = st.properties || {};
    var min = Math.max(1, Math.round((p.time || 0) / 60));
    if (p.type === 'WALKING') {
      var edge = (i === 0 || i === steps.length - 1);
      if (!edge && (p.time || 0) < 120) return;
      parts.push('도보 ' + min + '분');
      return;
    }
    var names = uniq_((p.vehicles || []).map(function (v) { return v.name; }));
    var label = p.type === 'SUBWAY' ? (names[0] || '지하철') : ('버스 ' + (names.slice(0, 3).join('/') || ''));
    var stops = p.stops || [];
    var from = stops.length ? stops[0].name : '';
    var to = stops.length ? stops[stops.length - 1].name : '';
    parts.push(label.trim() + (from && to ? '(' + from + '→' + to + ')' : '') + ' ' + min + '분');
  });
  return {
    travelMin: Math.ceil(best.properties.totalTime / 60),
    transfers: best.properties.transfers,
    summary: parts.join(' → '),
    alternatives: json.routes.length,
    link: (json.properties && json.properties.landingURL) || ''
  };
}

/** 구글 Routes API(TRANSIT, arrivalTime) 응답 → 출발 시각·소요·요약 */
function summarizeGoogle(json, arrivalTarget) {
  var r = json && json.routes && json.routes[0];
  if (!r) throw new Error('구글 경로 없음');
  var sec = function (s) { return parseInt(String(s || '0').replace('s', ''), 10) || 0; };
  var steps = [];
  (r.legs || []).forEach(function (l) { (l.steps || []).forEach(function (s) { steps.push(s); }); });
  var first = -1, last = -1;
  steps.forEach(function (s, i) { if (s.travelMode === 'TRANSIT') { if (first < 0) first = i; last = i; } });
  if (first < 0) {
    var total = sec(r.duration);
    return { travelMin: Math.ceil(total / 60), leaveAt: new Date(arrivalTarget.getTime() - total * 1000),
             summary: '도보 ' + Math.ceil(total / 60) + '분' };
  }
  var walkBefore = 0, walkAfter = 0;
  for (var j = 0; j < first; j++) walkBefore += sec(steps[j].staticDuration);
  for (var k = last + 1; k < steps.length; k++) walkAfter += sec(steps[k].staticDuration);
  var dFirst = steps[first].transitDetails.stopDetails;
  var dLast = steps[last].transitDetails.stopDetails;
  var leaveAt = new Date(new Date(dFirst.departureTime).getTime() - walkBefore * 1000);
  var arriveAt = new Date(new Date(dLast.arrivalTime).getTime() + walkAfter * 1000);
  var parts = [], walk = 0;
  var flushWalk = function (edge) {
    if (walk >= 120 || (edge && walk > 0)) parts.push('도보 ' + Math.max(1, Math.round(walk / 60)) + '분');
    walk = 0;
  };
  steps.forEach(function (s, i) {
    if (s.travelMode !== 'TRANSIT') { walk += sec(s.staticDuration); return; }
    flushWalk(parts.length === 0);
    var td = s.transitDetails || {};
    var line = td.transitLine || {};
    var name = line.nameShort || line.name || '대중교통';
    var sd = td.stopDetails || {};
    var mins = Math.max(1, Math.round((new Date(sd.arrivalTime) - new Date(sd.departureTime)) / MIN_MS));
    parts.push(name + '(' + ((sd.departureStop || {}).name || '') + '→' + ((sd.arrivalStop || {}).name || '') + ') ' + mins + '분');
  });
  flushWalk(true);
  return {
    travelMin: Math.ceil((arriveAt - leaveAt) / MIN_MS),
    leaveAt: leaveAt,
    arriveAt: arriveAt,
    summary: parts.join(' → ')
  };
}

/* ---------- TAGO 열차정보 응답 ---------- */

/** 대소문자 무시 필드 읽기 */
function pick_(o, name) {
  if (!o) return undefined;
  if (o[name] !== undefined) return o[name];
  var low = name.toLowerCase();
  for (var k in o) if (k.toLowerCase() === low) return o[k];
  return undefined;
}

function tagoItems(json) {
  var body = json && json.response && json.response.body;
  var header = json && json.response && json.response.header;
  if (header && header.resultCode && String(header.resultCode) !== '00') {
    throw new Error('열차정보 API 오류: ' + header.resultCode + ' ' + (header.resultMsg || ''));
  }
  var items = body && body.items && body.items.item;
  if (!items) return [];
  return Array.isArray(items) ? items : [items];
}

/** YYYYMMDDHHmmss → 'HH:mm' */
function tagoHM_(v) {
  var s = String(v || '');
  return s.length >= 12 ? s.substr(8, 2) + ':' + s.substr(10, 2) : '';
}

function parseTagoTrains(json) {
  return tagoItems(json).map(function (it) {
    var grade = String(pick_(it, 'traingradename') || '').trim();
    var no = String(pick_(it, 'trainno') || '').trim();
    return {
      grade: grade,
      trainNo: no,
      train: (grade ? grade + ' ' : '') + no,
      depTime: tagoHM_(pick_(it, 'depplandtime')),
      arrTime: tagoHM_(pick_(it, 'arrplandtime')),
      depName: pick_(it, 'depplacename') || '',
      arrName: pick_(it, 'arrplacename') || '',
      fare: pick_(it, 'adultcharge') || ''
    };
  }).sort(function (a, b) { return a.depTime < b.depTime ? -1 : a.depTime > b.depTime ? 1 : 0; });
}

/* ---------- 예매 문자 파싱 (Claude 키가 없을 때 쓰는 규칙 기반) ---------- */

function normStation(name) {
  var s = String(name || '').replace(/\s+/g, '');
  if (s.length > 1 && /역$/.test(s)) s = s.slice(0, -1);
  return s;
}

/**
 * 코레일 예매 안내 문자·알림톡 같은 텍스트에서 여정 추출
 * @param {string} text
 * @param {string} todayStr 'yyyy-MM-dd' (연도 추정용)
 * @return [{date, time, station, dest, arrTime, train, seat}]
 */
function parseTicketText(text, todayStr) {
  if (!text) return [];
  var T = String(text).replace(/\r/g, '')
    .replace(/：/g, ':').replace(/（/g, '(').replace(/）/g, ')')
    .replace(/->|=>|⇒|➡|➔|▶|〉|>/g, '→');
  var today = kst(todayStr, '00:00');
  var ty = +todayStr.slice(0, 4);
  var marks = { date: [], train: [], seat: [] };
  var m, re;

  var addDate = function (idx, y, mo, d) {
    mo = +mo; d = +d;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return;
    var year = y ? +y : ty;
    if (!y) {
      var cand = kst(year + '-' + pad2_(mo) + '-' + pad2_(d), '00:00');
      if (cand.getTime() < today.getTime() - 30 * 24 * 3600 * 1000) year += 1;
    }
    marks.date.push({ i: idx, v: year + '-' + pad2_(mo) + '-' + pad2_(d) });
  };
  re = /(\d{4})\s*[년.\-\/]\s*(\d{1,2})\s*[월.\-\/]\s*(\d{1,2})/g;
  while ((m = re.exec(T))) addDate(m.index, m[1], m[2], m[3]);
  re = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
  while ((m = re.exec(T))) {
    var covered = marks.date.some(function (dm) { return Math.abs(dm.i - m.index) < 8; });
    if (!covered) addDate(m.index, null, m[1], m[2]);
  }
  re = /(?:^|[^\d])(\d{1,2})\/(\d{1,2})\s*\(\s*[월화수목금토일]\s*\)/g;
  while ((m = re.exec(T))) addDate(m.index, null, m[1], m[2]);
  marks.date.sort(function (a, b) { return a.i - b.i; });

  re = /(KTX(?:\s*-\s*(?:산천|이음|청룡))?|ITX\s*-\s*(?:새마을|마음|청춘)|새마을호?|무궁화호?|SRT|누리로)\s*[-#]?\s*(\d{1,5})\s*(?:열차|호)?/gi;
  while ((m = re.exec(T))) {
    marks.train.push({ i: m.index, v: m[1].replace(/\s+/g, '').toUpperCase() + ' ' + m[2] });
  }
  re = /(\d{1,2})\s*호차\s*(\d{1,2}\s*[A-Da-d])?/g;
  while ((m = re.exec(T))) marks.seat.push({ i: m.index, v: m[1] + '호차' + (m[2] ? ' ' + m[2].replace(/\s+/g, '').toUpperCase() : '') });

  var segs = [];
  re = /([가-힣]{1,8})\s*\(?\s*(\d{1,2}):(\d{2})\s*\)?\s*(?:출발)?\s*→\s*([가-힣]{1,8})\s*\(?\s*(\d{1,2}):(\d{2})\s*\)?/g;
  while ((m = re.exec(T))) {
    segs.push({ i: m.index, end: m.index + m[0].length, dep: m[1], depT: m[2] + ':' + m[3], arr: m[4], arrT: m[5] + ':' + m[6] });
  }

  var lastBefore = function (list, i, floor) {
    var hit = null;
    list.forEach(function (x) { if (x.i < i && x.i >= (floor || 0)) hit = x; });
    return hit;
  };
  var firstAfter = function (list, i, within) {
    var hit = null;
    list.forEach(function (x) { if (!hit && x.i >= i && x.i - i <= within) hit = x; });
    return hit;
  };

  return segs.map(function (s, k) {
    var prevEnd = k > 0 ? segs[k - 1].end : 0;
    var d = lastBefore(marks.date, s.i) || marks.date[0];
    var tr = lastBefore(marks.train, s.i, prevEnd) || firstAfter(marks.train, s.end, 80);
    var se = firstAfter(marks.seat, s.end, 80) || lastBefore(marks.seat, s.i, prevEnd);
    var hh = s.depT.split(':');
    return {
      date: d ? d.v : '',
      time: pad2_(+hh[0]) + ':' + hh[1],
      station: normStation(s.dep),
      dest: normStation(s.arr),
      arrTime: s.arrT,
      train: tr ? tr.v : '',
      seat: se ? se.v : ''
    };
  }).filter(function (x) { return x.date && x.time; });
}

/* ================= 선호 버스 (2026-12-18) ================= */

var DAY_TYPE_NAMES = { wk: '평일', sat: '토요일', sun: '일요일', hol: '공휴일' };

/** 날짜 → 요일 구분 (wk 평일 · sat 토 · sun 일 · hol 공휴일). holidays: ['yyyy-MM-dd', ...] */
function dayTypeOf(dateStr, holidays) {
  if (holidays && holidays.indexOf(dateStr) >= 0) return 'hol';
  var w = kstParts_(kst(dateStr, '12:00')).w;
  return w === 6 ? 'sat' : w === 0 ? 'sun' : 'wk';
}

/** 500, '0500', '05:00', '20231226050000' → '05:00' */
function normHM(v) {
  if (v == null || v === '') return '';
  var s = String(v).trim();
  var m = /^(\d{1,2}):(\d{2})/.exec(s);
  if (m) return pad2_(+m[1]) + ':' + m[2];
  if (/^\d{14}$/.test(s)) return s.slice(8, 10) + ':' + s.slice(10, 12);
  if (/^\d{1,4}$/.test(s)) { s = ('0000' + s).slice(-4); return s.slice(0, 2) + ':' + s.slice(2); }
  return '';
}

function asList_(x) { return x == null ? [] : Array.isArray(x) ? x : [x]; }

/** 경기도 버스 API 응답 본문 꺼내기 (resultCode 0 정상, 4 결과 없음) */
function ggBody(json) {
  var r = (json && json.response) || json || {};
  var h = r.msgHeader || {};
  var code = h.resultCode != null ? +h.resultCode : 0;
  if (code !== 0 && code !== 4) throw new Error('경기버스 API ' + code + ' ' + (h.resultMessage || ''));
  return code === 4 ? {} : (r.msgBody || {});
}

/** 서울 버스 API 응답 본문 꺼내기 (headerCd 0 정상, 4 결과 없음) */
function seoulItems(json) {
  var h = (json && json.msgHeader) || {};
  var code = h.headerCd != null ? +h.headerCd : 0;
  if (code !== 0 && code !== 4) throw new Error('서울버스 API ' + code + ' ' + (h.headerMsg || ''));
  return asList_(json && json.msgBody && json.msgBody.itemList);
}

/**
 * 경기 노선정보(getBusRouteInfoItemv2) → 요일별 첫차·막차·배차
 * dir: 'up'(기점 출발) | 'down'(회차지 출발). 우리 정류장이 회차 뒤면 down.
 */
function parseGgRouteInfo(json, dir) {
  var it = ggBody(json).busRouteInfoItem || {};
  if (Array.isArray(it)) it = it[0] || {};
  var D = dir === 'down' ? 'Down' : 'Up';
  var one = function (pre, alloc) {
    var f = pre ? pre + D : D.toLowerCase();
    var minG = +it[alloc ? alloc + 'PeekAlloc' : 'peekAlloc'] || 0;
    var maxG = +it[alloc ? alloc + 'NPeekAlloc' : 'nPeekAlloc'] || 0;
    return { first: normHM(it[f + 'FirstTime']), last: normHM(it[f + 'LastTime']),
             minGap: minG || maxG || 0, maxGap: Math.max(minG, maxG) || 0 };
  };
  var out = {
    name: String(it.routeName || ''), region: String(it.regionName || ''),
    start: String(it.startStationName || ''), turn: String(it.turnStNm || it.endStationName || ''),
    wk: one('', ''), sat: one('sat', 'sat'), sun: one('sun', 'sun'), hol: one('we', 'we')
  };
  // 토·일·공휴일 값이 비어 있으면 평일 값으로 채움
  ['sat', 'sun', 'hol'].forEach(function (k) {
    if (!out[k].first) out[k].first = out.wk.first;
    if (!out[k].last) out[k].last = out.wk.last;
    if (!out[k].maxGap) { out[k].maxGap = out.wk.maxGap; out[k].minGap = out.wk.minGap; }
  });
  return out;
}

/** 서울 노선정보(getRouteInfo) → 요일 구분 없는 첫차·막차·배차 */
function parseSeoulRouteInfo(json) {
  var it = seoulItems(json)[0] || {};
  var gap = +it.term || 0;
  var one = { first: normHM(it.firstBusTm), last: normHM(it.lastBusTm), minGap: gap, maxGap: gap };
  return { name: String(it.busRouteNm || ''), region: '서울', start: String(it.stStationNm || ''), turn: String(it.edStationNm || ''),
           wk: one, sat: JSON.parse(JSON.stringify(one)), sun: JSON.parse(JSON.stringify(one)), hol: JSON.parse(JSON.stringify(one)), noWeekend: true };
}

/** 실시간 도착 → [{sec, stops, plate, seats}] (가까운 순) */
function parseGgArrival(json) {
  var it = ggBody(json).busArrivalItem || {};
  if (Array.isArray(it)) it = it[0] || {};
  var out = [];
  [1, 2].forEach(function (n) {
    var sec = it['predictTimeSec' + n];
    var min = it['predictTime' + n];
    if ((sec === '' || sec == null) && (min === '' || min == null)) return;
    sec = sec !== '' && sec != null ? +sec : (+min) * 60;
    if (isNaN(sec)) return;
    out.push({ sec: sec, stops: it['locationNo' + n] !== '' ? +it['locationNo' + n] : null,
               plate: String(it['plateNo' + n] || ''), seats: it['remainSeatCnt' + n] });
  });
  return { flag: String(it.flag || ''), buses: out };
}

function parseSeoulArrival(json) {
  var it = seoulItems(json)[0] || {};
  var out = [];
  [1, 2].forEach(function (n) {
    var msg = String(it['arrmsg' + n] || '');
    var sec = +it['traTime' + n];
    if (/운행종료|출발대기|정보없음/.test(msg) || isNaN(sec)) return;
    var st = /\[(\d+)번째 전\]/.exec(msg);
    out.push({ sec: sec, stops: st ? +st[1] : (/곧 도착/.test(msg) ? 0 : null), plate: String(it['plainNo' + n] || ''), msg: msg });
  });
  return { flag: '', buses: out };
}

/** 두 좌표 사이 걷는 시간(분): 직선거리 × 1.3 ÷ 70m/분, 올림 */
function walkMin(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  var R = 6371000, rad = Math.PI / 180;
  var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  var m = 2 * R * Math.asin(Math.sqrt(h));
  return Math.max(1, Math.ceil(m * 1.3 / 70));
}

/**
 * 도착 기록 → 요일 구분별 '자주 오는 시각' 시간표
 * records: [{date:'yyyy-MM-dd', type:'sat', hm:'HH:mm'}]. 6분 안에 모이는 기록을 한 회차로 묶고,
 * 서로 다른 날짜 minDays 이상에서 본 회차만 남긴다(가운데 값).
 */
function learnTimetable(records, type, minDays) {
  minDays = minDays || 2;
  var pts = records.filter(function (r) { return r.type === type && hm2min_(r.hm) != null; })
    .map(function (r) { return { m: hm2min_(r.hm), d: r.date }; })
    .sort(function (a, b) { return a.m - b.m; });
  var groups = [];
  pts.forEach(function (p) {
    var g = groups[groups.length - 1];
    if (g && p.m - g.pts[g.pts.length - 1].m <= 6) g.pts.push(p); else groups.push({ pts: [p] });
  });
  return groups.map(function (g) {
    var days = uniq_(g.pts.map(function (p) { return p.d; }));
    var ms = g.pts.map(function (p) { return p.m; }).sort(function (a, b) { return a - b; });
    var med = ms[Math.floor((ms.length - 1) / 2)];
    return { hm: pad2_(Math.floor(med / 60)) + ':' + pad2_(med % 60), days: days.length, spread: ms[ms.length - 1] - ms[0] };
  }).filter(function (x) { return x.days >= minDays; });
}

/**
 * 선호 버스 기준 출발 계획
 * o: trainDepart(Date), stationBufferMin, walkToStopMin, rideMin, walkAfterMin, busSafetyMin, gapMin(그날 최대 배차),
 *    learned([{hm}] 그날 요일 구분 학습 시간표), first/last('HH:mm' 정류장 기준 추정), roundMin, minBoardMin
 * 반환: arriveBy, boardBy(늦어도 이 시각 버스), leaveAt, latestAt, boardFrom, method('learned'|'interval'), travelMin, safetyMin, warn
 */
function busPlan(o) {
  var dep = o.trainDepart.getTime();
  var walk = Math.max(0, +o.walkToStopMin || 0), ride = Math.max(0, +o.rideMin || 0), after = Math.max(0, +o.walkAfterMin || 0);
  var safety = Math.max(0, +o.busSafetyMin || 0), gap = Math.max(1, +o.gapMin || 20);
  var arriveBy = dep - Math.max(0, +o.stationBufferMin || 0) * MIN_MS;
  var boardBy = arriveBy - (ride + after + safety) * MIN_MS;           // 이 시각까지 정류장에 오는 버스면 된다
  var dateStr = fmt(o.trainDepart, 'yyyy-MM-dd');
  var dayStart = kst(dateStr, '00:00').getTime();
  var res = { arriveBy: new Date(arriveBy), boardBy: new Date(boardBy), method: 'interval', warn: '', gapMin: gap };
  var cand = (o.learned || []).map(function (x) { return dayStart + hm2min_(x.hm) * MIN_MS; })
    .filter(function (t) { return t <= boardBy; });
  if (cand.length) {
    var bus = cand[cand.length - 1];
    res.method = 'learned';
    res.boardFrom = new Date(bus);
    res.leaveAt = new Date(floorToMinutes_(bus - (walk + 3) * MIN_MS, o.roundMin || 1));
    res.travelMin = Math.round((bus + (ride + after) * MIN_MS - res.leaveAt.getTime()) / MIN_MS);
  } else {
    // 배차 간격만 알 때: 최대 배차만큼 일찍 정류장에 서 있으면 어떤 경우에도 한 대는 탄다
    res.boardFrom = new Date(boardBy - gap * MIN_MS);
    res.leaveAt = new Date(floorToMinutes_(boardBy - (gap + walk) * MIN_MS, o.roundMin || 1));
    res.travelMin = walk + Math.round(gap / 2) + ride + after;            // 평균 대기(배차의 절반) 기준
  }
  res.latestAt = new Date(floorToMinutes_(boardBy - walk * MIN_MS, 1)); // 버스가 딱 맞춰 올 때 마지노선(실시간 확인 필요)
  res.safetyMin = safety;
  var bMin = (boardBy - dayStart) / MIN_MS;
  var f = hm2min_(o.first), l = hm2min_(o.last);
  if (f != null && bMin < f) res.warn = '이 시각에는 첫차 전이에요 (첫차 약 ' + o.first + ')';
  else if (l != null && (res.boardFrom.getTime() - dayStart) / MIN_MS > l) res.warn = '막차(약 ' + o.last + ') 뒤라 이 버스로는 어려워요';
  return res;
}

/**
 * 실시간 도착으로 '지금 나가세요' 판단
 * o: now(ms), buses([{sec,stops,plate}]), walkToStopMin, rideMin, walkAfterMin, busSafetyMin, arriveBy(ms), stopMarginMin(기본 2)
 * 반환 {status:'go'|'wait'|'missed'|'none', bus, leaveAt(ms), busAt(ms), minutesToLeave, others}
 *  - 열차에 맞출 수 있는 버스 중 가장 늦게 오는 버스를 고른다(이른 버스는 역에서 오래 기다림)
 */
function pickLiveBus(o) {
  var walk = +o.walkToStopMin || 0, margin = o.stopMarginMin == null ? 2 : +o.stopMarginMin;
  var need = ((+o.rideMin || 0) + (+o.walkAfterMin || 0) + (+o.busSafetyMin || 0)) * MIN_MS;
  var list = (o.buses || []).map(function (b) {
    var at = o.now + b.sec * 1000;
    var leave = at - (walk + margin) * MIN_MS;
    return { bus: b, busAt: at, leaveAt: leave, ok: at + need <= o.arriveBy, catchable: leave >= o.now - MIN_MS };
  });
  var good = list.filter(function (x) { return x.ok && x.catchable; });
  if (good.length) {
    var g = good[good.length - 1];
    return { status: 'go', bus: g.bus, busAt: g.busAt, leaveAt: g.leaveAt,
             minutesToLeave: Math.max(0, Math.round((g.leaveAt - o.now) / MIN_MS)), others: list };
  }
  if (list.some(function (x) { return x.ok; })) return { status: 'missed', others: list };
  if (list.length) return { status: 'late', others: list };   // 보이는 버스가 모두 너무 늦게 옴
  return { status: 'none', others: list };
}

/* ================= 실제 이용 학습 (v2.1, 2026-12-20) ================= */
/*
 * 경기 버스 위치 API(노선의 모든 차량 위치)를 몇 분마다 받아, 차량별로 정류장 순번이 어떻게 바뀌는지 따라간다.
 *  - 승차 정류장을 지난 시각 → 정류장 도착 기록(요일별 '자주 오는 시각')
 *  - 같은 차가 하차 정류장을 지난 시각 → 실제 승차 시간(무정차 통과·도로 사정이 그대로 반영)
 * 순환 노선(광명 200번처럼 종점 뒤 다시 1번)은 '바퀴'를 더해 진행 값(progress)으로 비교한다.
 */

/** 원래 순번 raw → 진행 값. last(이전 진행 값)보다 2정거장 이상 뒤로 가지 않도록 바퀴 수를 고름 */
function busProgress(raw, last, n) {
  raw = +raw;
  if (last == null || !n) return raw;
  var k = Math.max(0, Math.ceil((last - 2 - raw) / n));
  return raw + k * n;
}

/**
 * 두 위치 사이에서 기준 진행 값(target)을 지난 시각을 직선 보간
 * a, b: 이전·현재 진행 값, ta, tb: 시각(ms)
 */
function crossTime(a, ta, b, tb, target) {
  if (a == null || b == null || b <= a || !(a < target && b >= target)) return null;
  return Math.round(ta + (tb - ta) * (target - a) / (b - a));
}

/**
 * 위치 한 번 받을 때마다 호출. state는 캐시에 보관하는 JSON
 *  state: {t, prog:{plate:진행값}, boards:{plate:{p:승차 진행값, t:승차 시각}}}
 *  cur: [{plate, seq}], now(ms), o: {boardSeq, alightSeq(순환이면 n보다 클 수 있음), n(노선 정류장 수), maxGapMin}
 * 반환: {state, passes:[{plate, t}](승차 정류장 통과), rides:[{plate, boardT, alightT, min}]}
 */
function trackStep(state, cur, now, o) {
  state = state || { t: 0, prog: {}, boards: {} };
  var fresh = state.t && now - state.t <= (o.maxGapMin || 15) * MIN_MS;
  var prog = {}, passes = [], rides = [];
  var span = (o.alightSeq || o.boardSeq) - o.boardSeq;
  (cur || []).forEach(function (x) {
    if (!x.plate || x.seq == null || x.seq === '') return;
    var last = fresh ? state.prog[x.plate] : null;
    var p = busProgress(+x.seq, last, o.n);
    prog[x.plate] = p;
    if (last == null) return;
    // 승차 정류장(바퀴마다) 통과
    for (var m = 0; m <= 3; m++) {
      var target = o.boardSeq + m * (o.n || 0);
      var tc = crossTime(last, state.t, p, now, target);
      if (tc != null) { passes.push({ plate: x.plate, t: tc }); state.boards[x.plate] = { p: target, t: tc }; }
      if (!o.n) break;
    }
    // 하차 정류장 통과 → 승차 시간 한 건
    var bd = state.boards[x.plate];
    if (bd && span > 0) {
      var ta = crossTime(last, state.t, p, now, bd.p + span);
      if (ta != null && ta > bd.t) { rides.push({ plate: x.plate, boardT: bd.t, alightT: ta, min: Math.round((ta - bd.t) / MIN_MS) }); delete state.boards[x.plate]; }
    }
  });
  Object.keys(state.boards).forEach(function (k) { if (now - state.boards[k].t > 3 * 3600 * 1000) delete state.boards[k]; });
  state.t = now; state.prog = prog;
  return { state: state, passes: passes, rides: rides };
}

/**
 * 실측 승차 시간: 같은 요일 묶음(평일 / 주말·공휴일)에서 그 시각 ±2시간 기록 우선, 3건 미만이면 범위를 넓힘
 * samples: [{type, hm(승차 시각), min}] → {median, p90, n, scope} | null
 */
function learnRide(samples, type, hm, minN) {
  minN = minN || 3;
  var grp = function (t) { return t === 'wk' ? 'wk' : 'we'; };
  var at = hm2min_(hm);
  var ok = (samples || []).filter(function (x) { return +x.min > 0 && +x.min < 240; });
  var tries = [
    { scope: '같은 시간대', f: function (x) { return grp(x.type) === grp(type) && at != null && Math.abs(hm2min_(x.hm) - at) <= 120; } },
    { scope: (type === 'wk' ? '평일' : '주말·공휴일') + ' 전체', f: function (x) { return grp(x.type) === grp(type); } },
    { scope: '전체', f: function () { return true; } }
  ];
  for (var i = 0; i < tries.length; i++) {
    var v = ok.filter(tries[i].f).map(function (x) { return +x.min; }).sort(function (a, b) { return a - b; });
    if (v.length >= minN) {
      var q = function (r) { return v[Math.min(v.length - 1, Math.max(0, Math.ceil(r * v.length) - 1))]; };
      return { median: q(0.5), p90: q(0.9), n: v.length, scope: tries[i].scope };
    }
  }
  return null;
}

/**
 * 학습값을 반영한 승차 시간·버스 여유
 *  - 승차: 실측 3건 이상이면 가운데 값
 *  - 여유: 실측 5건 이상이면 (상위 10% − 가운데 값 + 2분), 최소 3분, 설정값보다 크게는 안 잡음
 */
function effectiveRide(profile, learned) {
  var ride = +profile.rideMin || 30, safety = +profile.safetyMin || 0, src = 'set';
  if (learned && learned.n >= 3) { ride = learned.median; src = 'learned'; }
  if (learned && learned.n >= 5) safety = Math.min(safety, Math.max(3, learned.p90 - learned.median + 2));
  return { ride: ride, safety: safety, src: src, n: learned ? learned.n : 0, scope: learned ? learned.scope : '' };
}

/* Node 테스트용 내보내기 (Apps Script에서는 무시됨) */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    kst: kst, parseStamp: parseStamp, fmt: fmt, stamp: stamp, computePlan: computePlan,
    isBeforeFirstTransit: isBeforeFirstTransit, parseOffsets: parseOffsets, buildSchedule: buildSchedule,
    dueAlerts: dueAlerts, buildMessage: buildMessage, kakaoMapLink: kakaoMapLink,
    summarizeKakao: summarizeKakao, summarizeGoogle: summarizeGoogle, parseTagoTrains: parseTagoTrains,
    tagoItems: tagoItems, parseTicketText: parseTicketText, normStation: normStation,
    dayTypeOf: dayTypeOf, normHM: normHM, ggBody: ggBody, seoulItems: seoulItems, parseGgRouteInfo: parseGgRouteInfo,
    parseSeoulRouteInfo: parseSeoulRouteInfo, parseGgArrival: parseGgArrival, parseSeoulArrival: parseSeoulArrival,
    walkMin: walkMin, learnTimetable: learnTimetable, busPlan: busPlan, pickLiveBus: pickLiveBus,
    busProgress: busProgress, crossTime: crossTime, trackStep: trackStep, learnRide: learnRide, effectiveRide: effectiveRide
  };
}
