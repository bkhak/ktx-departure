/* demo.js — 미리보기·테스트용 가짜 서버. Apps Script에 올리지 않는다. Logic.gs 함수를 그대로 쓴다. */
(function () {
  var today = fmt(new Date(), 'yyyy-MM-dd');
  var addDays = function (n) { return fmt(new Date(kst(today, '12:00').getTime() + n * 86400000), 'yyyy-MM-dd'); };
  var settings = {
    home_address: '서울 양천구 (예시 주소)', home_lat: '37.5262', home_lng: '126.8640', home_label: '서울 양천구 (예시 주소)',
    provider: 'kakao', safety_min: '10', safety_pct: '10', round_min: '5', min_board_min: '5',
    alert_offsets: '30,10,0', eve_time: '21:00', refresh_hours: '3', first_transit: '05:30', calendar: 'N', ntfy_server: 'https://ntfy.sh',
    live_lead_min: '30', bus_log: 'weekend', bus_log_hours: '06-23'
  };
  var stations = [
    { name: '서울', lat: 37.5547, lng: 126.9707, bufferMin: 15, manualMin: 50, recentMin: 41 },
    { name: '광명', lat: 37.4164, lng: 126.8848, bufferMin: 15, manualMin: 60, recentMin: 57 }
  ];
  var fakeRoute = {
    '서울': { travelMin: 41, summary: '도보 7분 → 6호선(마포구청→공덕) 12분 → 공항철도(공덕→서울역) 6분 → 도보 9분' },
    '광명': { travelMin: 57, summary: '도보 6분 → 버스 6637(성산동→신도림역) 24분 → 1호선(신도림→광명) 19분 → 도보 5분' }
  };
  var keys = { KAKAO_REST_KEY: true, NTFY_TOPIC: true, DATA_GO_KR_KEY: true, ANTHROPIC_API_KEY: false, GOOGLE_MAPS_KEY: false, NTFY_TOKEN: false };
  var triggers = true;
  var trips = [];
  // 예시: 광명 200번(경기) 남부법원.검찰청교차로(15259) 승차 → 광명역 방면. 값은 미리보기용 예시
  var busInfo = { name: '200', region: '광명', start: 'KTX광명역5번출구', turn: '목동7단지.종로학원',
    wk: { first: '05:00', last: '23:00', minGap: 20, maxGap: 30 }, sat: { first: '05:20', last: '22:40', minGap: 30, maxGap: 40 },
    sun: { first: '05:30', last: '22:30', minGap: 35, maxGap: 40 }, hol: { first: '05:30', last: '22:30', minGap: 35, maxGap: 40 } };
  var demoRecords = [];
  (function () {   // 예시 도착 기록: 지난 토·일 네 번씩
    var base = ['17:02', '17:41', '18:20', '19:00', '19:38'];
    for (var w = 1; w <= 3; w++) ['sat', 'sun'].forEach(function (ty, j) {
      base.forEach(function (hm, k) { var m = parseInt(hm, 10) * 60 + +hm.slice(3) + ((w + k + j) % 3) - 1;
        demoRecords.push({ date: addDays(-7 * w + j), type: ty, hm: ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2) }); });
    });
  })();
  var buses = [{ station: '광명', on: true, src: 'gg', route: '200', arsId: '15259', stopName: '남부법원.검찰청교차로', alightName: '광명역데시앙.일직동행정복지센터',
    staOrder: 33, alightOrder: 62, walkMin: 6, rideMin: 50, afterMin: 9, safetyMin: 10, dir: 'down', info: busInfo }];
  function busOf(n) { return buses.filter(function (b) { return b.station === normStation(n); })[0]; }
  function busView(b) {
    var learned = { count: demoRecords.length };
    ['wk', 'sat', 'sun', 'hol'].forEach(function (k) { learned[k] = learnTimetable(demoRecords, k, 2); });
    return { station: b.station, on: b.on, src: b.src, route: b.route, arsId: b.arsId, stopName: b.stopName, alightName: b.alightName,
      walkMin: b.walkMin, rideMin: b.rideMin, afterMin: b.afterMin, safetyMin: b.safetyMin, stops: b.alightOrder - b.staOrder, info: b.info, dir: b.dir, learned: learned };
  }
  var seq = 1;

  function station(n) { return stations.filter(function (s) { return s.name === normStation(n); })[0]; }

  function recalc(t) {
    var st = station(t.station);
    if (!st) throw new Error(t.station + '역은 역 목록에 없습니다.');
    var b = t.mode === 'bus' ? busOf(t.station) : null;
    if (b && b.on) {
      var type = dayTypeOf(t.date, []), day = b.info[type];
      var learned = learnTimetable(demoRecords, type, 2);
      var pl = busPlan({ trainDepart: kst(t.date, t.time), stationBufferMin: st.bufferMin, walkToStopMin: b.walkMin, rideMin: b.rideMin,
        walkAfterMin: b.afterMin, busSafetyMin: b.safetyMin, gapMin: day.maxGap, learned: learned, roundMin: +settings.round_min });
      t.provider = 'bus'; t.travelMin = pl.travelMin; t.safetyMin = pl.safetyMin;
      t.arriveBy = stamp(pl.arriveBy); t.leaveAt = stamp(pl.leaveAt); t.latestAt = stamp(pl.latestAt);
      t.routeSummary = '도보 ' + b.walkMin + '분 → ' + b.route + '번(' + b.stopName + '→' + b.alightName + ') 약 ' + b.rideMin + '분 → 도보 ' + b.afterMin + '분';
      t.calcAt = stamp(new Date()); t.note = pl.warn || '';
      t.bus = { route: b.route, stop: b.stopName, arsId: b.arsId, alight: b.alightName, type: type, typeName: DAY_TYPE_NAMES[type],
        gap: (day.minGap !== day.maxGap ? day.minGap + '~' : '') + day.maxGap + '분', first: day.first, last: day.last, from: b.info.turn,
        method: pl.method, boardFrom: fmt(pl.boardFrom, 'HH:mm'), boardBy: fmt(pl.boardBy, 'HH:mm'), learned: learned.map(function (x) { return x.hm; }) };
      return;
    }
    t.bus = null;
    var r = settings.provider === 'manual' ? { travelMin: st.manualMin, summary: '수동 설정 소요시간' } : fakeRoute[st.name];
    var plan = computePlan({ trainDepart: kst(t.date, t.time), travelMin: r.travelMin, stationBufferMin: st.bufferMin,
      safetyFixedMin: +settings.safety_min, safetyPct: +settings.safety_pct, roundMin: +settings.round_min, minBoardMin: +settings.min_board_min });
    t.provider = settings.provider === 'manual' ? 'manual' : settings.provider;
    t.travelMin = r.travelMin; t.safetyMin = plan.safetyMin;
    t.arriveBy = stamp(plan.arriveBy); t.leaveAt = stamp(plan.leaveAt); t.latestAt = stamp(plan.latestAt);
    t.routeSummary = r.summary; t.calcAt = stamp(new Date()); t.note = '';
  }

  function view(t) {
    var st = station(t.station);
    var leave = parseStamp(t.leaveAt);
    var sent = t.sentMap || {};
    return {
      id: t.id, status: t.status, date: t.date, time: t.time, station: t.station, dest: t.dest, train: t.train, memo: t.memo,
      provider: t.provider, travelMin: t.travelMin, safetyMin: t.safetyMin, bufferMin: st ? st.bufferMin : null,
      arriveBy: t.arriveBy, leaveAt: t.leaveAt, latestAt: t.latestAt, routeSummary: t.routeSummary, calcAt: t.calcAt, note: t.note,
      depIso: kst(t.date, t.time).toISOString(), leaveIso: leave.toISOString(), mode: t.mode || '', bus: t.bus || null,
      dateLabel: fmt(kst(t.date, '12:00'), 'M월 d일 (E)'),
      early: settings.provider !== 'manual' && isBeforeFirstTransit(leave, settings.first_transit),
      mapLink: kakaoMapLink({ lat: +settings.home_lat, lng: +settings.home_lng }, st),
      schedule: buildSchedule(t, settings).map(function (it) {
        return { key: it.key, label: it.kind === 'eve' ? '전날 안내' : (it.off === 0 ? '출발 시각' : it.off + '분 전'),
                 at: fmt(it.at, it.kind === 'eve' ? 'M/d HH:mm' : 'HH:mm'), state: sent[it.key] || '' };
      })
    };
  }

  function add(t) {
    t.id = t.id || ('demo' + (seq++)); t.status = t.status || '예정';
    recalc(t);
    var i = trips.map(function (x) { return x.id; }).indexOf(t.id);
    if (i >= 0) trips[i] = t; else trips.push(t);
    return t;
  }

  add({ date: addDays(9), time: '07:58', station: '서울', dest: '부산', train: 'KTX 015', memo: '5호차 7A' });
  // 다가오는 일요일 광명 20:13 KTX 155 (승차권 영수증 예시와 같은 열차)
  var sunday = (function () { for (var i = 1; i <= 7; i++) { if (dayTypeOf(addDays(i), []) === 'sun') return addDays(i); } })();
  add({ date: sunday, time: '20:13', station: '광명', dest: '동대구', train: 'KTX 155', memo: '일반실', mode: 'bus' });
  add({ date: addDays(-6), time: '09:00', station: '서울', dest: '대전', train: 'KTX 019', memo: '', status: '완료' });

  function state() {
    return {
      settings: JSON.parse(JSON.stringify(settings)), stations: JSON.parse(JSON.stringify(stations)),
      trips: trips.map(view).sort(function (a, b) { return a.depIso < b.depIso ? -1 : 1; }),
      buses: buses.map(busView),
      keys: JSON.parse(JSON.stringify(keys)), triggers: triggers, now: new Date().toISOString(), today: today
    };
  }

  window.__DEMO_API = {
    apiGetState: state,
    apiSaveSettings: function (p, sp) {
      Object.keys(p || {}).forEach(function (k) { settings[k] = String(p[k]); });
      (sp || []).forEach(function (x) { var st = station(x.name); if (st) { st.bufferMin = +x.bufferMin; st.manualMin = +x.manualMin; } });
      return state();
    },
    apiSaveKeys: function (o) { Object.keys(o || {}).forEach(function (k) { keys[k] = true; }); return state(); },
    apiSetHome: function (a) { settings.home_address = a; settings.home_label = a + ' (미리보기: 좌표는 예시)'; return state(); },
    apiCompareStations: function () {
      return stations.map(function (st) { return { name: st.name, travelMin: fakeRoute[st.name].travelMin, summary: fakeRoute[st.name].summary, bufferMin: st.bufferMin }; });
    },
    apiSaveTrip: function (t) {
      var copy = { id: t.id || null, date: t.date, time: t.time, station: normStation(t.station), dest: normStation(t.dest || ''),
                   train: t.train, memo: t.memo, source: t.source, mode: t.mode };
      kst(copy.date, copy.time);
      var saved = add(copy);
      return { state: state(), id: saved.id };
    },
    apiRecalc: function (id) { trips.forEach(function (t) { if (t.id === id) recalc(t); }); return state(); },
    apiDeleteTrip: function (id) { trips = trips.filter(function (t) { return t.id !== id; }); return state(); },
    apiSearchTrains: function (date, dep, arr) {
      var base = [['05:13', '001'], ['06:33', '007'], ['07:58', '015'], ['09:28', '021'], ['12:28', '033'], ['15:28', '045'], ['18:28', '057'], ['21:28', '069']];
      return base.map(function (b, i) {
        var dm = parseInt(b[0], 10) * 60 + parseInt(b[0].slice(3), 10) + 150 + (i % 3) * 7;
        var at = ('0' + Math.floor(dm / 60) % 24).slice(-2) + ':' + ('0' + dm % 60).slice(-2);
        return { grade: i % 4 === 3 ? 'ITX-새마을' : 'KTX', trainNo: b[1], train: (i % 4 === 3 ? 'ITX-새마을 ' : 'KTX ') + b[1],
                 depTime: b[0], arrTime: at, depName: dep, arrName: arr, fare: 59800 };
      });
    },
    apiParseTicket: function (text, img) {
      if (img) throw new Error('미리보기에서는 캡처 읽기(Claude)를 쓸 수 없어요. 문자 내용을 붙여넣어 보세요.');
      return { via: 'regex', trips: parseTicketText(text, today) };
    },
    apiTestNotify: function () { return '미리보기라 실제 알림은 보내지 않았어요'; },
    apiInstallTriggers: function () { triggers = true; return state(); },
    apiBusFind: function (ars, route) {
      var names = ['KTX광명역5번출구', '광명역B주차장', '광명역A주차장', '이케아.롯데몰광명점'];
      var stops = [];
      for (var i = 1; i <= 64; i++) stops.push({ seq: i, id: String(200000 + i), no: i === 33 ? '15259' : String(38000 + i),
        name: i === 33 ? '남부법원.검찰청교차로' : i === 31 ? '목동7단지.종로학원' : i === 62 ? '광명역데시앙.일직동행정복지센터' : i === 63 ? '광명역써밋플레이스' : i === 64 ? '광명역파크자이' : names[i - 1] || ('정류장 ' + i),
        lat: i <= 3 ? 37.4166 : i >= 62 ? 37.4180 + (i - 62) * 0.001 : 37.45 + (i < 33 ? i : 66 - i) * 0.0025, lng: i <= 3 ? 126.8855 : i >= 62 ? 126.8870 : 126.87 });
      stops[32].lat = 37.5240; stops[32].lng = 126.8660;
      return [{ src: 'gg', route: String(route), routeId: '213000029', region: '광명', routeType: '일반좌석버스', turnSeq: 31, boardSeq: 33, stops: stops }];
    },
    apiBusSave: function (p) {
      var b = busOf(p.station);
      if (!b) { b = { station: normStation(p.station), info: busInfo, on: true }; buses.push(b); }
      ['route', 'arsId', 'stopName', 'alightName', 'staOrder', 'alightOrder', 'src'].forEach(function (k) { if (p[k] != null) b[k] = p[k]; });
      ['walkMin', 'rideMin', 'afterMin', 'safetyMin'].forEach(function (k) { if (p[k] != null && p[k] !== '') b[k] = +p[k]; });
      if (p.on != null) b.on = !!p.on;
      trips.forEach(function (t) { if (t.mode === 'bus' && t.station === b.station) recalc(t); });
      return state();
    },
    apiBusDelete: function (st) { buses = buses.filter(function (b) { return b.station !== normStation(st); }); return state(); },
    apiBusLive: function (st, id) {
      var b = busOf(st), now = Date.now();
      var raw = [{ sec: 7 * 60, stops: 4, plate: '경기70사1234' }, { sec: 43 * 60, stops: 21, plate: '경기70사5678' }];
      var out = { route: b.route, stop: b.stopName, flag: 'PASS', buses: raw.map(function (x) { return { min: Math.round(x.sec / 60), at: fmt(new Date(now + x.sec * 1000), 'HH:mm'), stops: x.stops }; }) };
      var t = trips.filter(function (x) { return x.id === id; })[0];
      if (t && now >= parseStamp(t.leaveAt).getTime() - 2 * 3600 * 1000) {
        var pk = pickLiveBus({ now: now, buses: raw, walkToStopMin: b.walkMin, rideMin: b.rideMin, walkAfterMin: b.afterMin, busSafetyMin: b.safetyMin, arriveBy: parseStamp(t.arriveBy).getTime() });
        out.status = pk.status;
        if (pk.status === 'go') { out.leaveHM = fmt(new Date(pk.leaveAt), 'HH:mm'); out.busHM = fmt(new Date(pk.busAt), 'HH:mm'); out.minutesToLeave = pk.minutesToLeave; }
      }
      return out;
    }
  };
})();
