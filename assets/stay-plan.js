/* 滞在の枠ごとの空きと合計（試作）
   Beds24 の旧版の問い合わせ口 getAvailabilities に、枠（泊数）ごとに問い合わせる。
   price は宿泊料（宿泊税と3人目からの追加を含む）。清掃料は1滞在ごとに足す。
   照会に失敗したときは、表を出さず「予約ページで確かめる」だけを残す。

   使い方: <div class="sp" data-sp-frames="7,14,28,56" data-sp-referer="lp-ja-plan" data-sp-prop="370159">…</div>
   中に .sp-prop（select、任意）・.sp-date（input[type=date]）・.sp-adults（select）・.sp-out を置く */
(function () {
  var API = 'https://api.beds24.com/json/getAvailabilities';
  var CLEANING = 5450;
  var MAX_GUESTS = { '370159': 5, '370160': 6, '370161': 4 };
  var LABEL = { 1: '1泊', 2: '2泊', 7: '1週間', 14: '2週間', 21: '3週間', 28: '4週間', 56: '8週間' };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d, sep) { return d.getFullYear() + sep + pad(d.getMonth() + 1) + sep + pad(d.getDate()); }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function yen(n) { return Math.round(n).toLocaleString('ja-JP') + '円'; }
  function parseDate(s) { var p = (s || '').split('-'); return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]) : null; }

  function query(prop, start, nights, adults) {
    var body = JSON.stringify({ checkIn: ymd(start, ''), lastNight: ymd(addDays(start, nights - 1), ''), propId: prop, numAdult: String(adults) });
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: body })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        var room = null;
        Object.keys(j).forEach(function (k) { if (j[k] && typeof j[k] === 'object' && 'roomsavail' in j[k]) room = j[k]; });
        if (!room) throw new Error('no room');
        // roomsavail と price は、数字で返るときと文字列で返るときがある
        var price = Number(room.price);
        var avail = Number(room.roomsavail) > 0 && isFinite(price) && price > 0;
        return { nights: nights, avail: avail, price: avail ? price : null };
      });
  }

  function bookUrl(prop, start, nights, adults, referer) {
    return 'https://beds24.com/booking2.php?propid=' + prop + '&lang=ja&checkin=' + ymd(start, '-') +
      '&numnight=' + nights + '&numadult=' + adults + '&referer=' + encodeURIComponent(referer);
  }

  function init(el) {
    var frames = (el.getAttribute('data-sp-frames') || '7,14,28,56').split(',').map(Number);
    var referer = el.getAttribute('data-sp-referer') || 'lp-ja-plan';
    var propSel = el.querySelector('.sp-prop');
    var dateIn = el.querySelector('.sp-date');
    var adultsSel = el.querySelector('.sp-adults');
    var out = el.querySelector('.sp-out');
    var seq = 0;
    // 最初の日付は自動で入れる。客が日付を選ぶまでは、空いていなければ先の日付へ寄せる
    var autoDate = true, movedFrom = null;

    var today = new Date(); today.setHours(0, 0, 0, 0);
    dateIn.min = ymd(addDays(today, 1), '-');
    dateIn.max = ymd(addDays(today, 365), '-');
    var defaultDate = ymd(addDays(today, 30), '-');
    if (!dateIn.value) dateIn.value = defaultDate;

    function prop() { return propSel ? propSel.value : el.getAttribute('data-sp-prop'); }
    function fillAdults() {
      var max = MAX_GUESTS[prop()] || 4, cur = Number(adultsSel.value) || 2, html = '';
      for (var i = 1; i <= max; i++) html += '<option value="' + i + '"' + (i === Math.min(cur, max) ? ' selected' : '') + '>' + i + '名</option>';
      adultsSel.innerHTML = html;
    }

    function fallback(p, start, adults) {
      out.innerHTML = '<p class="sp-note">いまは空きと料金を表示できません。予約ページでお確かめください。</p>' +
        '<a class="ds-btn ds-btn-primary" href="' + bookUrl(p, start, frames[0], adults, referer) + '" data-book="direct" data-pos="plan-fallback">予約ページで確かめる</a>';
    }

    function run() {
      var p = prop(), start = parseDate(dateIn.value), adults = Number(adultsSel.value) || 2, my = ++seq;
      if (!start) return;
      out.setAttribute('aria-busy', 'true');
      out.innerHTML = '<p class="sp-note">空きと料金を確かめています…</p>';
      var asks = frames.slice();
      var wantHint = frames.indexOf(28) >= 0 && frames.indexOf(21) < 0;
      if (wantHint) asks.push(21);
      Promise.all(asks.map(function (n) { return query(p, start, n, adults).catch(function () { return { nights: n, error: true }; }); }))
        .then(function (rs) {
          if (my !== seq) return;
          out.removeAttribute('aria-busy');
          var shown = rs.filter(function (r) { return frames.indexOf(r.nights) >= 0; });
          if (shown.every(function (r) { return r.error; })) { fallback(p, start, adults); return; }
          if (autoDate && !movedFrom && shown.every(function (r) { return !r.error && !r.avail; })) { seek(p, start, adults, my, rs); return; }
          render(p, start, adults, rs);
        });
    }

    // 1週間ずつ先へ（最大12回＝約3か月）、いちばん短い枠が空いている着く日を探す
    function seek(p, start, adults, my, rs) {
      out.setAttribute('aria-busy', 'true');
      out.innerHTML = '<p class="sp-note">空いている日を探しています…</p>';
      var max = new Date(dateIn.max.replace(/-/g, '/'));
      (function step(k) {
        var d = addDays(start, 7 * k);
        if (k > 12 || d > max) { if (my === seq) { out.removeAttribute('aria-busy'); render(p, start, adults, rs); } return; }
        query(p, d, frames[0], adults).then(function (r) {
          if (my !== seq) return;
          if (r.avail) { movedFrom = start; dateIn.value = ymd(d, '-'); run(); } else { step(k + 1); }
        }).catch(function () { if (my === seq) { out.removeAttribute('aria-busy'); render(p, start, adults, rs); } });
      })(1);
    }

    function render(p, start, adults, rs) {
          var wantHint = frames.indexOf(28) >= 0 && frames.indexOf(21) < 0;
          var shown = rs.filter(function (r) { return frames.indexOf(r.nights) >= 0; });
          var rows = shown.map(function (r) {
            var name = LABEL[r.nights] || r.nights + '泊';
            var sub = (name === r.nights + '泊' ? '' : r.nights + '泊・') + ymd(addDays(start, r.nights), '/').slice(5) + ' 発';
            var head = '<th scope="row">' + name + '<small>' + sub + '</small></th>';
            if (r.error) return '<tr class="is-na">' + head + '<td colspan="3">表示できません</td><td><a class="sp-link" href="' + bookUrl(p, start, r.nights, adults, referer) + '" data-book="direct" data-pos="plan">予約ページで確かめる</a></td></tr>';
            if (!r.avail) return '<tr class="is-na">' + head + '<td colspan="3">空きなし</td><td></td></tr>';
            var total = r.price + CLEANING;
            return '<tr>' + head +
              '<td data-k="RATE">' + yen(r.price) + '</td>' +
              '<td data-k="TOTAL"><b>' + yen(total) + '</b><small>清掃料 ' + yen(CLEANING) + ' を含む</small></td>' +
              '<td data-k="PER NIGHT">' + yen(total / r.nights) + '</td>' +
              '<td><a class="ds-btn ds-btn-primary ds-btn-sm" href="' + bookUrl(p, start, r.nights, adults, referer) + '" data-book="direct" data-pos="plan" data-nights="' + r.nights + '">この日程でリクエストする</a></td></tr>';
          }).join('');
          var hint = '';
          if (wantHint) {
            var r21 = rs.filter(function (r) { return r.nights === 21; })[0], r28 = rs.filter(function (r) { return r.nights === 28; })[0];
            if (r21 && r28 && r21.avail && r28.avail && r28.price < r21.price) {
              hint = '<p class="sp-hint">3週間をお考えなら、4週間のほうが合計がお安くなります（この日程で3週間は ' + yen(r21.price + CLEANING) + '、4週間は ' + yen(r28.price + CLEANING) + '）。</p>';
            }
          }
          var moved = movedFrom ? '<p class="sp-note sp-moved">' + ymd(movedFrom, '/') + ' 着は空いていないため、空いている着く日（' + ymd(start, '/') + '）で表示しています。</p>' : '';
          out.innerHTML = moved + '<table class="sp-table"><thead><tr><th lang="en">STAY</th><th lang="en">RATE</th><th lang="en">TOTAL</th><th lang="en">PER NIGHT</th><th><span class="sp-sr">予約</span></th></tr></thead><tbody>' + rows + '</tbody></table>' + hint +
            '<p class="sp-note">' + ymd(start, '/') + ' 着・' + adults + '名。宿泊料は宿泊税と3人目からの料金を含みます。合計は、宿泊料に清掃料（1滞在 ' + yen(CLEANING) + '）を足した額です。</p>';
    }

    var t = null;
    function later() { clearTimeout(t); t = setTimeout(run, 250); }
    function userChanged() { movedFrom = null; later(); }
    if (propSel) propSel.addEventListener('change', function () { fillAdults(); if (autoDate) dateIn.value = defaultDate; userChanged(); });
    dateIn.addEventListener('change', function () { autoDate = false; userChanged(); });
    adultsSel.addEventListener('change', userChanged);
    fillAdults();
    run();
  }

  if (!window.fetch || !window.Promise) return;
  Array.prototype.forEach.call(document.querySelectorAll('.sp'), function (el) {
    // 開け閉めの欄（details）は、はじめて開いたときに問い合わせる
    if (el.tagName === 'DETAILS' && !el.open) {
      el.addEventListener('toggle', function once() { if (el.open) { el.removeEventListener('toggle', once); init(el); } });
    } else {
      init(el);
    }
  });
})();
