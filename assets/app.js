(function () {
  'use strict';

  var MAX_QTY = 99999;
  var TIER_BASE = 'السعر العادي';
  var HINTS = {
    empty: 'اكتب عدد العبوات.',
    fraction: 'اكتب عدد صحيح من غير كسور.',
    min: 'أقل عدد عبوة واحدة.',
    max: 'أقصى عدد في الحاسبة 99999 عبوة.',
    other: 'اكتب أرقام بس.'
  };

  var $ = function (id) { return document.getElementById(id); };
  var form = $('calc-form'), select = $('product'), qty = $('qty'), plus = $('plus'), minus = $('minus');
  var weight = $('weight'), hint = $('qty-hint'), qtyBox = qty.parentNode, resetBtn = $('reset-btn');
  var rLitreRow = $('r-litre-row'), rLitre = $('r-litre'), rBottleRow = $('r-bottle-row'), rUnitCur = $('r-unit-cur');
  var result = $('result'), rCtx = $('r-ctx'), rUnit = $('r-unit'), rTier = $('r-tier'), rSave = $('r-save'), rTotal = $('r-total');
  var announcer = $('announce');

  // ---------- the single price source ----------
  // Every price, product name and tier rule comes from prices.json; nothing is hard-coded here or in
  // the markup, so a live feed can replace that one file later. A feed that fails any check below is
  // refused as a whole and the page asks the customer to get in touch instead of showing a wrong price.
  var PRICE_SOURCE = 'prices.json';
  var OFFER_SOURCE = 'offer.json';
  // Today's offer lives in one place: offer.json, next to prices.json. The page never invents one.
  // Shape: {"format":1,"active":true,"pct":10,"condition":{"type":"minLitres","litres":1},
  //         "endsAt":"2026-12-21T23:59:59+02:00"}
  // condition.type is "all" (any order qualifies) or "minLitres" (the order must be at least that many
  // litres; one litre = 2 bottles). endsAt is an instant with an offset; once it passes the offer is gone
  // by itself. Leave it out for no deadline. A missing or broken offer file never breaks the page: the
  // offer is simply not shown.
  var offer = null;
  var FEED_FORMAT = 1;
  var BOTTLES_PER_LITRE = 0n;
  var controls = document.querySelectorAll('#calc-form input, #calc-form select, #calc-form button, #order input, #order button');
  function unavailable() {
    controls.forEach(function (el) { el.disabled = true; });
    result.classList.add('is-stale');
    rCtx.textContent = 'الحاسبة مش متاحة دلوقتي، كلّمنا وهنبعتلك السعر.';
    [rUnit, rTier, rSave, rTotal].forEach(function (el) { el.textContent = '—'; });
    rLitreRow.hidden = true;
    document.documentElement.setAttribute('data-prices', 'unavailable');
  }
  controls.forEach(function (el) { el.disabled = true; });
  result.classList.add('is-stale');
  rCtx.textContent = 'بنحمّل الأسعار…';
  [rUnit, rTier, rSave, rTotal].forEach(function (el) { el.textContent = '—'; });

  fetch(PRICE_SOURCE, { cache: 'no-cache', credentials: 'same-origin' })
    .then(function (res) { if (!res.ok) throw new Error('http'); return res.json(); })
    .then(start, unavailable);

  function start(feed) {
  // Prices as BigInt piastres, percentages as BigInt per-mille, so every result is exact.
  var products = [];
  try {
    if (!feed || feed.format !== FEED_FORMAT || feed.currency !== 'EGP' || !Array.isArray(feed.products)) throw new Error('bad');
    if (!(Number.isInteger(feed.bottlesPerLitre) && feed.bottlesPerLitre > 0)) throw new Error('bad');
    BOTTLES_PER_LITRE = BigInt(feed.bottlesPerLitre);
    var names = {};
    products = feed.products.map(function (p) {
      if (!p || typeof p.name !== 'string' || !p.name.trim() || names[p.name]) throw new Error('bad');
      names[p.name] = true;
      // The feed is written per litre, the way she prices it. A bottle is half a litre, so the bottle price
      // (the unit that is sold and shown on top) is half the litre price, rounded to the piastre.
      // A feed that still carries "bottle" (the half-litre price) is read as twice that, so the two files can
      // land a minute apart without the page breaking in between.
      var perLitre = typeof p.perLitre === 'number' ? p.perLitre : (typeof p.bottle === 'number' ? p.bottle * Number(BOTTLES_PER_LITRE) : null);
      if (typeof perLitre !== 'number' || !isFinite(perLitre)) throw new Error('bad');
      var litreP = Math.round(perLitre * 100);
      if (Math.abs(perLitre * 100 - litreP) > 1e-6 || !(litreP > 0)) throw new Error('bad');
      var base = roundDiv(BigInt(litreP), BOTTLES_PER_LITRE);
      if (!(base > 0n)) throw new Error('bad');
      var ladder = null;
      if (p.ladder && p.ladder.type === 'litreRate') {
        // Volume rate for every bottle in the order: starts at the normal price, never rises.
        if (!Array.isArray(p.ladder.points) || !p.ladder.points.length) throw new Error('bad');
        var prevFrom = 0n, prevRate = null;
        var rpts = p.ladder.points.map(function (s) {
          var rate = Math.round(s.perLitre * 100);
          if (!Number.isInteger(s.from) || typeof s.perLitre !== 'number' || Math.abs(s.perLitre * 100 - rate) > 1e-6 || !(rate > 0)) throw new Error('bad');
          var f = BigInt(s.from), r = BigInt(rate);
          if (!(f > prevFrom) || (prevRate !== null && r > prevRate)) throw new Error('bad');
          prevFrom = f; prevRate = r;
          return { from: f, rate: r };
        });
        if (rpts[0].from !== 1n || rpts[0].rate !== BigInt(litreP)) throw new Error('bad');
        ladder = { type: 'litreRate', points: rpts };
      } else if (p.ladder) {
        if (p.ladder.type !== 'percent') throw new Error('bad');
        var last = 1, lastPm = 0;
        if (!Array.isArray(p.ladder.points)) throw new Error('bad');
        var points = p.ladder.points.map(function (s) {
          if (!Number.isInteger(s.from)) throw new Error('bad');
          var pm = Math.round(s.pct * 10);
          if (!(s.from > last) || !(pm > lastPm) || pm >= 1000) throw new Error('bad');
          last = s.from; lastPm = pm;
          return { from: BigInt(s.from), pm: BigInt(pm) };
        });
        var cap = Math.round(p.ladder.max * 10);
        if (!points.length || !(cap > 0) || cap >= 1000) throw new Error('bad');
        ladder = { type: 'percent', points: points, cap: BigInt(cap) };
      }
      return { name: p.name, base: base, ladder: ladder };
    });
  } catch (e) { products = []; }

  if (!products.length) { unavailable(); return; }
  controls.forEach(function (el) { el.disabled = false; });

  // "Quantity price from N bottles" for the selected product: N is where its own ladder first lowers
  // the price (from the feed). No ladder, no line.
  function renderFact(product) {
    var l = product.ladder, from = null;
    // Percent ladder: the discount starts at its first point. Volume rate: the price starts falling one bottle after its first point.
    if (l) from = l.type === 'percent' ? l.points[0].from : (l.points.length > 1 && l.points[1].rate < l.points[0].rate ? l.points[0].from + 1n : null);
    $('fact-ladder').hidden = from === null;
    if (from === null) { $('fact-ladder-text').textContent = ''; return; }
    $('fact-ladder-text').textContent = 'سعر الكمية من ' + (from === 2n ? 'عبوتين' : String(from) + (from <= 10n ? ' عبوات' : ' عبوة'));
  }

  // ---------- product hint + tips (customer copy, shipped separately from prices) ----------
  var copyByName = {};
  try {
    JSON.parse($('product-copy').textContent).forEach(function (c) {
      if (c && typeof c.name === 'string') copyByName[c.name] = { hint: typeof c.hint === 'string' ? c.hint : '', tips: Array.isArray(c.tips) ? c.tips.filter(function (t) { return typeof t === 'string' && t; }) : [] };
    });
  } catch (e) { copyByName = {}; }
  var productField = $('product-field');

  // Wrap Latin runs (Vat, UV, Post-Curing, A2…) so they read cleanly inside Arabic text.
  function fillMixed(el, text) {
    var re = /[A-Za-z][A-Za-z0-9&\-]*(?:\s+[A-Za-z][A-Za-z0-9&\-]*)*/g, last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
      var b = document.createElement('bdi'); b.lang = 'en'; b.textContent = m[0]; el.appendChild(b);
      last = m.index + m[0].length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }
  // Only what exists is rendered: no hint → no hint element; no tips → no list.
  // ---------- product photo (real bottle photos only, mapped in #product-images) ----------
  // A product with no photo in the map shows no picture at all: never a stand-in bottle.
  var imageByName = {};
  try {
    var imgMap = JSON.parse($('product-images').textContent);
    Object.keys(imgMap).forEach(function (k) {
      var v = imgMap[k];
      if (v && typeof v.src === 'string' && /^assets\/products\/[a-z0-9-]+\.(webp|jpg|png)$/.test(v.src)) imageByName[k] = { src: v.src, alt: typeof v.alt === 'string' ? v.alt : '' };
    });
  } catch (e) { imageByName = {}; }
  // Warm the browser cache once the page is idle, so switching products shows the photo at once.
  var preloaded = false;
  function preloadImages() {
    if (preloaded) return; preloaded = true;
    Object.keys(imageByName).forEach(function (k) { var i = new Image(); i.decoding = 'async'; i.src = imageByName[k].src; });
  }

  function renderCopy(product) {
    ['product-show', 'product-hint', 'product-tips'].forEach(function (id) { var old = $(id); if (old) old.parentNode.removeChild(old); });
    var c = copyByName[product.name] || { hint: '', tips: [] };
    var described = [];
    var photo = imageByName[product.name];
    var host = productField, show = null;
    if (photo) {
      show = document.createElement('div'); show.className = 'product-show'; show.id = 'product-show';
      var fig = document.createElement('figure'); fig.className = 'product-photo';
      var img = document.createElement('img');
      img.width = 300; img.height = 588; img.decoding = 'async';
      img.alt = photo.alt || ('عبوة ' + product.name);
      img.addEventListener('load', function () { fig.classList.add('is-ready'); });
      img.addEventListener('error', function () { if (show.parentNode) show.classList.add('no-photo'); });
      img.src = photo.src;
      if (img.complete && img.naturalWidth) fig.classList.add('is-ready');
      fig.appendChild(img); show.appendChild(fig);
      host = document.createElement('div'); host.className = 'product-text'; show.appendChild(host);
      productField.appendChild(show);
      preloadImages();
    }
    if (c.hint) {
      var p = document.createElement('p'); p.className = 'product-hint'; p.id = 'product-hint';
      fillMixed(p, c.hint); host.appendChild(p); described.push('product-hint');
    }
    if (c.tips.length) {
      var ul = document.createElement('ul'); ul.className = 'product-tips'; ul.id = 'product-tips';
      c.tips.forEach(function (t) { var li = document.createElement('li'); fillMixed(li, t); ul.appendChild(li); });
      host.appendChild(ul); described.push('product-tips');
    }
    if (show && !described.length) show.classList.add('photo-only');
    if (described.length) select.setAttribute('aria-describedby', described.join(' ')); else select.removeAttribute('aria-describedby');
  }

  products.forEach(function (p, i) {
    var o = document.createElement('option');
    o.value = String(i);
    o.textContent = p.name;
    o.lang = 'en';
    select.appendChild(o);
  });

  // ---------- exact money formatting (integer piastres) ----------
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  // Whole pounds show without decimals; anything with piastres shows two decimals (832.50).
  function money(p) {
    p = BigInt(p);
    var whole = p / 100n, frac = Number(p % 100n);
    return frac === 0 ? group(whole) : group(whole) + '.' + (frac < 10 ? '0' : '') + frac;
  }
  // Round a positive fraction num/den to the nearest integer, halves up.
  function roundDiv(num, den) { return (2n * num + den) / (2n * den); }
  // Spoken Egyptian Arabic for n bottles (one bottle = half a kilo), no decimals.
  function weightText(n) {
    var SPOKEN = { 1: 'نص كيلو', 2: 'كيلو', 3: 'كيلو ونص', 4: 'كيلوين', 5: 'كيلوين ونص' };
    if (SPOKEN[n]) return SPOKEN[n];
    var whole = Math.floor(n / 2);
    return group(whole) + ' كيلو' + (n % 2 ? ' ونص' : '');
  }

  // ---------- quantity parsing (Arabic-Indic, Persian and Western digits) ----------
  function toWestern(s) {
    return s.replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
            .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x6F0); });
  }
  function parseQty(rawValue) {
    var s = toWestern(String(rawValue)).replace(/^[\s\u200e\u200f]+|[\s\u200e\u200f]+$/g, '');
    if (s === '') return { error: 'empty' };
    if (/^\+?\d+$/.test(s)) {
      var n = parseInt(s.replace('+', ''), 10);
      if (n < 1) return { error: 'min' };
      if (n > MAX_QTY) return { error: 'max' };
      return { value: n };
    }
    if (/^[-\u2212]\s*\d/.test(s)) return { error: 'min' };
    if (/^\d*[.\u066B]\d+$/.test(s)) return { error: 'fraction' };
    if (/^\d+\/\d+$/.test(s)) return { error: 'fraction' };
    return { error: 'other' };
  }

  // ---------- calculation ----------
  // Discount for n bottles as an exact fraction of per-mille: { num, den }.
  // Below the first point: 0. Between two points: linear. From the last point on: the last value.
  // The family's stated maximum always wins over the formula.
  // Volume-rate ladder: rate at n bottles as an exact fraction of piastres per volume unit, plus its segment.
  // Linear between points, flat from the last point on; the rate applies to every bottle.
  function litreRate(ladder, n) {
    var N = BigInt(n), pts = ladder.points;
    if (N >= pts[pts.length - 1].from) return { num: pts[pts.length - 1].rate, den: 1n, seg: pts.length - 1 };
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (N >= a.from && N < b.from) { var span = b.from - a.from; return { num: a.rate * span + (N - a.from) * (b.rate - a.rate), den: span, seg: i }; }
    }
    return { num: pts[0].rate, den: 1n, seg: 0 };
  }
  function discount(ladder, n) {
    var N = BigInt(n), pts = ladder.points, d = { num: 0n, den: 1n, seg: -1 };
    if (N >= pts[pts.length - 1].from) d = { num: pts[pts.length - 1].pm, den: 1n, seg: pts.length - 1 };
    else for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (N >= a.from && N < b.from) {
        var span = b.from - a.from;
        d = { num: a.pm * span + (N - a.from) * (b.pm - a.pm), den: span, seg: i };
      }
    }
    if (d.num > ladder.cap * d.den) d = { num: ladder.cap, den: 1n, seg: d.seg };
    return d;
  }
  function pctText(d) {
    var pm = roundDiv(d.num, d.den); // one decimal place
    var whole = pm / 10n, tenth = pm % 10n;
    return String(whole) + (tenth === 0n ? '' : '.' + tenth) + '%';
  }
  function segText(ladder, seg) {
    var pts = ladder.points, a = pts[seg].from;
    return seg === pts.length - 1 ? 'شريحة ' + a + ' عبوة وأكتر' : 'شريحة ' + a + ' لـ' + pts[seg + 1].from + ' عبوة';
  }

  // total = price × n × (1 − discount/100), rounded to the nearest pound.
  function compute(product, n) {
    var N = BigInt(n), full = product.base * N;
    if (!product.ladder) return { unit: product.base, total: full, save: 0n, tier: null };
    if (product.ladder.type === 'litreRate') {
      // Bottle price = volume rate ÷ bottles per volume unit (to the piastre); total = bottle price × n, exactly.
      var lr = litreRate(product.ladder, n);
      if (lr.num === product.ladder.points[0].rate * lr.den) return { unit: product.base, total: full, save: 0n, tier: null };
      var u = roundDiv(lr.num, lr.den * BOTTLES_PER_LITRE), t = u * N;
      return { unit: u, total: t, save: full - t, tier: { pct: null, seg: segText(product.ladder, lr.seg) } };
    }
    var d = discount(product.ladder, n);
    if (d.num === 0n) return { unit: product.base, total: full, save: 0n, tier: null };
    var keep = 1000n * d.den - d.num, scale = 1000n * d.den;
    var total = roundDiv(full * keep, scale * 100n) * 100n;   // whole pounds, in piastres
    var unit = roundDiv(product.base * keep, scale);          // per bottle, to the piastre
    return { unit: unit, total: total, save: full - total, tier: { pct: pctText(d), seg: segText(product.ladder, d.seg) } };
  }
  // The lowest bottle price a product is allowed to reach on its own terms: the family's stated maximum
  // discount for a percent ladder, the last volume rate for a litre ladder, and no discount at all for a
  // product with no ladder (SG Resin). An offer is never allowed to go under this.
  function floorUnit(product) {
    var l = product.ladder;
    if (!l) return product.base;
    if (l.type === 'percent') return roundDiv(product.base * (1000n - l.cap), 1000n);
    var pts = l.points;
    return roundDiv(pts[pts.length - 1].rate, BOTTLES_PER_LITRE);
  }
  // Today's offer, applied per line. The customer gets the better of the two, never both added together:
  // the line price is max(offer, quantity tier), so whichever leaves the lower bottle price wins.
  // TO MAKE THEM STACK: replace the `offUnit >= r.unit` test below with a combined calculation
  // (apply offer.pm to the already-tiered price, then re-check the floor).
  function withOffer(product, n, r) {
    if (!offer) return r;
    var N = BigInt(n);
    if (N < offer.minBottles) return r;
    var offUnit = roundDiv(product.base * (1000n - offer.pm), 1000n);
    var floor = floorUnit(product);
    if (offUnit < floor) offUnit = floor;      // never below the product's own floor
    if (offUnit >= r.unit) { r.offerSeen = true; return r; }   // tier wins (or ties): unchanged
    return { unit: offUnit, total: offUnit * N, save: product.base * N - offUnit * N, tier: r.tier, offer: true, offerSeen: true };
  }
  function tierString(r) {
    if (r.offer) return 'عرض اليوم ' + offer.pctText;
    return !r.tier ? TIER_BASE : r.tier.pct ? 'خصم الكمية ' + r.tier.pct + ' — ' + r.tier.seg : 'سعر الكمية — ' + r.tier.seg;
  }
  function renderTier(r) {
    rTier.textContent = '';
    if (r.offer) {
      var opct = document.createElement('bdi'); opct.dir = 'ltr'; opct.textContent = offer.pctText;
      rTier.appendChild(document.createTextNode('عرض اليوم '));
      rTier.appendChild(opct);
      return;
    }
    if (!r.tier || !r.tier.pct) { rTier.textContent = tierString(r); return; }
    var pct = document.createElement('bdi'); pct.dir = 'ltr'; pct.textContent = r.tier.pct;
    rTier.appendChild(document.createTextNode('خصم الكمية '));
    rTier.appendChild(pct);
    rTier.appendChild(document.createTextNode(' — ' + r.tier.seg));
  }

  var announceTimer = null;
  function announce(text, now) {
    clearTimeout(announceTimer);
    var say = function () { announcer.textContent = ''; setTimeout(function () { announcer.textContent = text; }, 30); };
    if (now) say(); else announceTimer = setTimeout(say, 700);
  }

  var current = null;
  function update(opts) {
    opts = opts || {};
    var product = products[select.selectedIndex] || products[0];
    if (renderCopy.shown !== product.name) { renderCopy(product); renderFact(product); renderCopy.shown = product.name; }
    // Every product leads with the half-litre price (the bottle that is sold) and carries the litre price
    // beneath it. Totals always come from the half-litre (bottle) rate.
    rLitreRow.hidden = false;
    rBottleRow.classList.remove('is-secondary');
    rUnitCur.textContent = 'جنيه';
    var q = parseQty(qty.value);

    if (q.error) {
      current = null;
      qty.setAttribute('aria-invalid', 'true');
      qtyBox.classList.add('is-invalid');
      hint.textContent = HINTS[q.error];
      hint.hidden = false;
      weight.textContent = '';
      result.classList.add('is-stale');
      rCtx.textContent = 'صحّح عدد العبوات عشان نحسب السعر.';
      [rUnit, rTier, rSave, rTotal, rLitre].forEach(function (el) { el.textContent = '—'; });
      minus.setAttribute('aria-disabled', 'false');
      if (!opts.silent) announce(HINTS[q.error], opts.now);
      return null;
    }

    var n = q.value, r = withOffer(product, n, compute(product, n));
    current = { n: n, product: product, r: r };
    qty.removeAttribute('aria-invalid');
    qtyBox.classList.remove('is-invalid');
    hint.hidden = true;
    hint.textContent = '';
    weight.textContent = 'يعني ' + weightText(n);
    result.classList.remove('is-stale');

    rCtx.textContent = '';
    var nm = document.createElement('bdi'); nm.lang = 'en'; nm.textContent = product.name;
    var qn = document.createElement('bdi'); qn.textContent = group(n);
    rCtx.appendChild(nm); rCtx.appendChild(document.createTextNode(' · ')); rCtx.appendChild(qn);
    rCtx.appendChild(document.createTextNode(' عبوة'));

    rUnit.textContent = money(r.unit);
    rLitre.textContent = money(r.unit * BOTTLES_PER_LITRE);
    renderTier(r);
    rSave.textContent = money(r.save);
    rTotal.textContent = money(r.total);
    minus.setAttribute('aria-disabled', n <= 1 ? 'true' : 'false');

    if (!opts.silent) {
      announce(product.name + '، ' + group(n) + ' عبوة. سعر النص لتر ' + money(r.unit) + ' جنيه، سعر اللتر ' + money(r.unit * BOTTLES_PER_LITRE) + ' جنيه، ' +
        tierString(r) + '. وفّرت ' + money(r.save) + ' جنيه. الإجمالي ' + money(r.total) + ' جنيه.', opts.now);
    }
    return r;
  }

  function setQty(n) { qty.value = String(n); update(); }

  select.addEventListener('change', function () { update(); });
  qty.addEventListener('input', function () { update(); });
  plus.addEventListener('click', function () { setQty(current ? Math.min(MAX_QTY, current.n + 1) : 1); });
  minus.addEventListener('click', function () {
    if (!current) { setQty(1); return; }
    if (current.n <= 1) return;
    setQty(current.n - 1);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var r = update({ now: true });
    if (!r) { qty.focus(); return; }
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    result.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
    result.focus({ preventScroll: true });
  });

  resetBtn.addEventListener('click', function () {
    select.selectedIndex = 0;
    qty.value = '1';
    orderName.value = '';
    orderPhone.value = '';
    ['name', 'phone', 'qty'].forEach(function (k) { setErr(k, k === 'name' ? orderName : k === 'phone' ? orderPhone : null, false); });
    setStatus('', '');
    update({ now: true });
  });

  // ---------- order: WhatsApp handoff ----------
  // Builds a ready-written message and opens WhatsApp; the customer presses send there. Name and phone
  // live only in the two inputs: never stored, logged or sent anywhere by this page.
  var WHATSAPP_NUMBER = '201029223237';
  var orderToggle = $('order-toggle'), orderForm = $('order-form'), orderName = $('order-name'), orderPhone = $('order-phone');
  var orderErr = { name: $('order-name-err'), phone: $('order-phone-err'), qty: $('order-qty-err') };
  var ORDER_HINTS = {
    name: 'اكتب اسمك.',
    phone: 'اكتب رقم موبايل مصري صحيح: يبدأ بـ 01 وبعده 9 أرقام.',
    qty: 'صحّح عدد العبوات الأول عشان نجهّز الطلب.'
  };
  function setErr(key, input, on) {
    orderErr[key].textContent = on ? ORDER_HINTS[key] : '';
    orderErr[key].hidden = !on;
    if (input) { if (on) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
  }
  // Egyptian mobile: 01 + 9 digits; +20 / 0020 forms accepted. Returns the local 01… form or null.
  function egyptMobile(raw) {
    var s = toWestern(String(raw)).replace(/[\s\-().\u200e\u200f]/g, '');
    var m = /^(?:0|\+20|0020)(1\d{9})$/.exec(s);
    return m ? '0' + m[1] : null;
  }
  function kilos(n) { var N = BigInt(n); return group(N / 2n) + (N % 2n ? '.5' : ''); }
  // The offer line is added only when an offer is live and the order qualifies, so an order with no
  // offer reads exactly as it did before.
  function offerLine(r) {
    if (!offer || !r.offerSeen) return null;
    return 'عرض اليوم: ' + offer.pctText + (r.offer ? '' : ' (خصم الكمية أعلى)');
  }
  function orderMessage(c, name, phone) {
    var lines = [
      'طلب من صفحة أسعار MakTech 3D',
      'الصنف: ' + c.product.name,
      'عدد العبوات: ' + group(c.n) + ' عبوة (' + kilos(c.n) + ' كيلو)',
      'سعر العبوة: ' + money(c.r.unit) + ' جنيه',
      'الإجمالي: ' + money(c.r.total) + ' جنيه'
    ];
    var ol = offerLine(c.r);
    if (ol) lines.push(ol);
    lines.push('الاسم: ' + name, 'رقم الموبايل: ' + phone);
    return lines.join('\n');
  }
  orderToggle.addEventListener('click', function () {
    var open = orderForm.hidden;
    orderForm.hidden = !open;
    orderToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) orderName.focus();
  });
  orderName.addEventListener('input', function () { if (orderName.value.trim()) setErr('name', orderName, false); });
  orderPhone.addEventListener('input', function () { if (egyptMobile(orderPhone.value)) setErr('phone', orderPhone, false); });
  orderForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var c = update({ silent: true }) && current;
    var name = orderName.value.replace(/\s+/g, ' ').trim();
    var phone = egyptMobile(orderPhone.value);
    setErr('qty', null, !c);
    setErr('name', orderName, !name);
    setErr('phone', orderPhone, !phone);
    if (!c || !name || !phone) {
      announce([!c && ORDER_HINTS.qty, !name && ORDER_HINTS.name, !phone && ORDER_HINTS.phone].filter(Boolean).join(' '), true);
      if (!c) qty.focus(); else if (!name) orderName.focus(); else orderPhone.focus();
      return;
    }
    var url = 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(orderMessage(c, name, phone));
    var w = window.open(url, '_blank');
    if (w) try { w.opener = null; } catch (err) { /* cross-origin: nothing to clear */ }
  });

  // ---------- order: send by email ----------
  // The order leaves the customer's browser straight to Web3Forms, which emails it to MakTech's inbox.
  // Nothing is stored on this page and nothing is kept in the browser: the name and phone live only in
  // the two inputs and are cleared once the order is on its way.
  var WEB3FORMS_KEY = '484909fb-69d3-4f60-83f0-0abda3816ab3';
  var emailBtn = $('order-email'), orderStatus = $('order-status'), sending = false;
  function setStatus(kind, text) {
    if (!orderStatus) return;
    orderStatus.hidden = !text;
    orderStatus.textContent = text || '';
    orderStatus.className = 'order-status' + (kind ? ' is-' + kind : '');
  }
  function orderFields(c, name, phone) {
    var f = {
      access_key: WEB3FORMS_KEY,
      subject: 'طلب جديد من صفحة أسعار MakTech 3D: ' + c.product.name,
      from_name: 'MakTech 3D - صفحة الأسعار',
      'الصنف / Product': c.product.name,
      'عدد العبوات / Bottles': group(c.n) + ' عبوة',
      'الوزن / Weight': kilos(c.n) + ' كيلو',
      'سعر العبوة / Unit price': money(c.r.unit) + ' جنيه',
      'الإجمالي / Total': money(c.r.total) + ' جنيه'
    };
    var ol = offerLine(c.r);
    if (ol) f['عرض اليوم / Offer'] = ol.replace('عرض اليوم: ', '');
    f['الاسم / Name'] = name;
    f['رقم الموبايل / Phone'] = phone;
    f.botcheck = '';
    return f;
  }
  if (emailBtn) {
    emailBtn.addEventListener('click', function () {
      if (sending) return;
      var c = update({ silent: true }) && current;
      var name = orderName.value.replace(/\s+/g, ' ').trim();
      var phone = egyptMobile(orderPhone.value);
      setErr('qty', null, !c);
      setErr('name', orderName, !name);
      setErr('phone', orderPhone, !phone);
      if (!c || !name || !phone) {
        setStatus('', '');
        announce([!c && ORDER_HINTS.qty, !name && ORDER_HINTS.name, !phone && ORDER_HINTS.phone].filter(Boolean).join(' '), true);
        if (!c) qty.focus(); else if (!name) orderName.focus(); else orderPhone.focus();
        return;
      }
      sending = true;
      emailBtn.disabled = true;
      setStatus('wait', 'بنبعت طلبك…');
      fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(orderFields(c, name, phone))
      }).then(function (res) {
        return res.json().then(function (json) { return { ok: res.ok, json: json }; }, function () { return { ok: false, json: null }; });
      }).then(function (out) {
        if (!out.ok || !out.json || out.json.success !== true) throw new Error('send');
        sending = false;
        emailBtn.disabled = false;
        orderName.value = '';
        orderPhone.value = '';
        setErr('name', orderName, false);
        setErr('phone', orderPhone, false);
        setStatus('ok', 'وصلنا طلبك، وهنكلمك على رقمك. شكراً!');
        announce('وصلنا طلبك.', true);
      }).catch(function () {
        sending = false;
        emailBtn.disabled = false;
        setStatus('err', 'مقدرناش نبعت الطلب دلوقتي. جرّب تاني بعد شوية أو كمّل على واتساب.');
      });
    });
  }

  // ---------- today's offer ----------
  var offerCard = $('offer-card');
  function condText(c) {
    if (c.type === 'all') return 'على أي طلب';
    var l = c.litres;
    var word = l === 1 ? 'لتر واحد' : l === 2 ? 'لترين' : String(l) + ' لتر';
    return 'على أي طلب من ' + word + ' أو أكتر';
  }
  function endsText(ts) {
    try {
      return 'العرض لحد ' + new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' }).format(new Date(ts));
    } catch (e) { return ''; }
  }
  function readOffer(feed) {
    if (!feed || feed.format !== 1 || feed.active !== true) return null;
    if (typeof feed.pct !== 'number' || !isFinite(feed.pct)) return null;
    var pm = Math.round(feed.pct * 10);
    if (!(pm > 0) || pm >= 1000) return null;
    var c = feed.condition && typeof feed.condition === 'object' ? feed.condition : { type: 'all' };
    var minBottles = 0n;
    if (c.type === 'minLitres') {
      if (typeof c.litres !== 'number' || !isFinite(c.litres) || !(c.litres > 0)) return null;
      minBottles = BigInt(Math.ceil(c.litres * Number(BOTTLES_PER_LITRE)));
    } else if (c.type !== 'all') return null;
    var endsAt = null, ends = '';
    if (feed.endsAt != null) {
      endsAt = Date.parse(String(feed.endsAt));
      if (!isFinite(endsAt)) return null;
      if (Date.now() > endsAt) return null;    // deadline passed: no offer
      ends = endsText(endsAt);
    }
    return { pm: BigInt(pm), pctText: pctText({ num: BigInt(pm), den: 1n }), minBottles: minBottles, condText: condText(c), ends: ends };
  }
  function renderOffer() {
    if (!offerCard) return;
    offerCard.hidden = !offer;
    if (!offer) return;
    $('offer-pct').textContent = offer.pctText;
    $('offer-cond').textContent = offer.condText;
    $('offer-ends').hidden = !offer.ends;
    $('offer-ends').textContent = offer.ends;
  }
  fetch(OFFER_SOURCE, { cache: 'no-cache', credentials: 'same-origin' })
    .then(function (res) { if (!res.ok) throw new Error('http'); return res.json(); })
    .then(function (feed) { offer = readOffer(feed); }, function () { offer = null; })
    .then(function () { renderOffer(); update({ silent: true }); });

  select.selectedIndex = 0;
  qty.value = '1';
  update({ silent: true });
  document.documentElement.setAttribute('data-prices', 'ready');
  }
})();
