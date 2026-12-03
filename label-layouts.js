/* NRRL — barcode label layouts, shared by the laptop app (normal and direct printing) and the phone app.
   The engine decides where everything goes, in printer dots; a "backend" measures text, draws barcodes
   and turns the result into SVG, printer commands (TSPL) or a canvas picture.

   Rules (from the owner):
   1. Retail and wholesale rates must both be big and readable.
   2. A retail customer must not get any idea of the wholesale rate: it is only ever printed as a code
      (prefix + wholesale rate × multiplier, e.g. NRRL300 for ₹150) or, in layout G, as a "batch number".

   How space is shared (top to bottom on most layouts): name, barcode, the small code under the barcode,
   rates. "Rate size" decides how much of the label height the rates get. When a rate is too wide for the
   label at that height, its letters are drawn narrower (condensed), so a bigger rate size always makes the
   rates taller. The barcode always keeps a scannable height; at Huge and Biggest the small code under it
   is left out when that is the only way to make the rates bigger (the barcode still has the code). */
(function (root) {
  'use strict';

  const LAYOUTS = [
    ['A', 'Two lines, full width'], ['B', 'Two columns'], ['C', 'Black price strip'], ['D', 'Price on top'],
    ['E', 'Boxed rates'], ['F', 'Barcode left, rates right'], ['G', 'Code looks like a batch number'], ['H', 'Shop name band'],
    ['I', 'Big barcode, rates below'],
  ];
  const EMPHASIS = [['both', 'Both equal'], ['retail', 'Retail bigger'], ['wholesale', 'Wholesale bigger']];
  // rate sizes: the value saved in settings (percent), its name, the share of the label height the rates may
  // take, and how narrow the letters may get (1 = normal width) to reach that height
  const RATE_SIZES = [
    { v: 100, name: 'Normal', share: 0.30, squeeze: 1 },
    { v: 130, name: 'Large', share: 0.38, squeeze: 0.9 },
    { v: 160, name: 'Extra large', share: 0.46, squeeze: 0.8 },
    { v: 200, name: 'Huge', share: 0.54, squeeze: 0.72 },
    { v: 250, name: 'Biggest', share: 0.62, squeeze: 0.64 },
  ];
  // the rate size for a saved percent (old values like 120 or 300 go to the nearest one)
  const rateSize = pct => {
    const p = +pct > 3 ? +pct : (+pct || 1) * 100;
    return RATE_SIZES.reduce((a, b) => Math.abs(b.v - p) < Math.abs(a.v - p) ? b : a);
  };

  const UNIT_SHORT = { pcs: 'pc', pc: 'pc', piece: 'pc', pieces: 'pc', dozen: 'doz', doz: 'doz', pkt: 'pkt', packet: 'pkt', pack: 'pack', box: 'box', set: 'set', roll: 'roll', mtr: 'mtr', kg: 'kg' };
  const unitShort = u => UNIT_SHORT[String(u || 'pcs').toLowerCase()] || String(u || 'pc');
  const plain = n => { const v = Math.round((+n || 0) * 100) / 100; return (v % 1 ? v.toFixed(2) : String(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };

  /* What the label says. o: { showRetail, showWholesale, prefix, mult } */
  function rates(item, o) {
    const r = o.showRetail !== false && +item.retail > 0 ? { k: 'r', main: '₹' + plain(item.retail), unit: '/' + unitShort(item.unit) } : null;
    let w = null, batch = '';
    if (o.showWholesale !== false && +item.wholesale > 0) {
      const mult = isFinite(+o.mult) && +o.mult > 0 ? +o.mult : 2;
      const val = plain(+item.wholesale * mult).replace(/,/g, '');
      const wu = unitShort(item.wholesale_unit || item.unit);
      w = { k: 'w', main: (o.prefix == null ? 'NRRL' : String(o.prefix)) + val, unit: '/' + wu };
      batch = 'B/' + val + '-' + wu.slice(0, 1).toUpperCase(); // layout G: looks like a stock/batch number
    }
    return { r, w, batch };
  }
  const UNIT_K = 0.6; // "/pc" next to the rate, this much of the rate's size
  const runsOf = x => [[x.main, 1], [x.unit, UNIT_K]];

  /* Text fitting for backends whose fonts scale smoothly (SVG, canvas).
     width(text, k, style) gives the width in dots of `text` at font size k (k = 1 for the main text).
     style.squeeze: the letters may be drawn this narrow (0.64 … 1) to make the text taller.
     Returns { w, h, base, size, xs, parts:[{t, size, x, w}], style }. */
  function smoothFit(width) {
    return function fit(runs, maxW, maxH, style) {
      style = style || {};
      const sq = Math.max(0.5, Math.min(1, +style.squeeze || 1));
      const w1 = Math.max(runs.reduce((a, [t, k]) => a + width(t, k, style), 0), 0.001); // width at font size 1
      const asc = style.mono ? 0.78 : 0.76;
      const size = Math.max(1, Math.min(maxH / 0.98, maxW / (w1 * sq)));
      const xs = Math.min(1, maxW / (w1 * size));
      let x = 0;
      const parts = runs.map(([t, k]) => { const w = width(t, k, style) * size * xs; const p = { t, size: size * k, x, w }; x += w; return p; });
      return { w: x, h: size * 0.98, base: size * asc, size, xs, parts, style };
    };
  }

  /* --- the layouts ---
     L = { wD, hD, dpm, layout, emph, rateScale, sizes, showRetail, showWholesale, prefix, mult, shop, logo }
     sizes: { r, w, n } in mm, chosen by hand (Custom); they replace Rate size and "Bigger rate" 
     be = backend: fit(runs, maxW, maxH, style), barcode(code, maxW, maxH, {wide}) → {w,h,…} | null, logo(maxW, maxH) → {w,h} | null */
  const rateHeight = els => { const t = els.filter(e => e.rate); return t.length ? Math.min(...t.map(e => e.fit.h)) : 0; };
  // custom sizes chosen by hand, in mm: { r: retail rate, w: wholesale code, n: item name } (0 = automatic)
  const customOf = L => {
    const z = L && L.sizes; if (!z) return null;
    const v = k => Math.max(0, Math.min(40, +z[k] || 0));
    const c = { r: v('r'), w: v('w'), n: v('n') };
    return c.r || c.w || c.n ? c : null;
  };
  function layout(item, L, be) {
    if (customOf(L)) return layoutOne(item, L, be);
    const els = layoutOne(item, L, be);
    const i = RATE_SIZES.indexOf(rateSize(L.rateScale));
    if (i > 0) {
      const prev = layout(item, { ...L, rateScale: RATE_SIZES[i - 1].v / 100 }, be);
      if (rateHeight(prev) > rateHeight(els) + 0.5) return prev;
    }
    return els;
  }
  function layoutOne(item, L, be) {
    const out = [], W = L.wD, H = L.hD, mm = v => Math.round(v * L.dpm);
    // 1.8 mm from the sides and 1.1 mm from top and bottom: printers can shift the print about a millimetre
    const pad = mm(1.8), vpad = mm(1.1), gap = mm(1), avW = W - 2 * pad, inH = H - 2 * vpad;
    const CU = customOf(L); // sizes chosen by hand
    const RS = CU ? RATE_SIZES[4] : rateSize(L.rateScale), lvl = RATE_SIZES.indexOf(RS);
    const SQ = CU ? 0.7 : RS.squeeze, BIG = { bold: true, squeeze: SQ };
    const R = rates(item, L);
    const emph = L.emph === 'retail' || L.emph === 'wholesale' ? L.emph : 'both';
    let list = [R.r, R.w].filter(Boolean);
    if (emph === 'wholesale') list = [R.w, R.r].filter(Boolean);
    let ratio = emph === 'both' || list.length < 2 ? 1 : 0.78; // the other rate, when one is bigger
    // custom: the size asked for each rate (mm → dots); the bigger one leads, the other is in proportion
    const want = x => x ? mm(x.k === 'r' ? (CU.r || CU.w || 5) : (CU.w || CU.r || 5)) : 0;
    let hP = 0;
    if (CU && list.length) {
      list.sort((a, b) => want(b) - want(a));
      hP = want(list[0]);
      ratio = list.length > 1 ? Math.max(0.2, want(list[1]) / hP) : 1;
    }
    const text = (fit, x, y, extra) => { out.push({ kind: 'text', x: Math.round(x), y: Math.round(y), fit, ...(extra || {}) }); return fit; };
    const col = c => c ? { color: c } : null;
    // rate text, and which rate it is (the size checks and the custom-size controls use it)
    const rt = (c, k) => ({ ...(c ? { color: c } : {}), rate: true, ...(k ? { which: k } : {}) });
    const minBar = Math.max(mm(4.5), Math.min(mm(9), inH * 0.22)); // never shorter than this: it must scan
    let NAME_MAX = Math.max(mm(2.4), Math.min(mm(6), H * 0.14)), NAME_MIN = mm(2.5);
    if (CU && CU.n) NAME_MAX = NAME_MIN = Math.max(mm(1.5), Math.min(mm(CU.n), inH * 0.45));
    const CODE_H = Math.max(mm(1.5), Math.min(mm(3), H * 0.08));

    // a long name gets a little smaller (not below 80% of its row), then is cut with "…"
    function fitName(name, maxW, maxH, style) {
      name = String(name || '');
      const st = { bold: true, squeeze: 0.86, ...(style || {}) };
      let f = be.fit([[name, 1]], maxW, maxH, st);
      const least = Math.min(maxH, Math.max(maxH * 0.8, NAME_MIN));
      if (f.h >= least - 0.5 || name.length < 4) return f;
      let n = name;
      while (n.length > 3) { n = n.slice(0, -1); f = be.fit([[n.replace(/\s+$/, '') + '…', 1]], maxW, maxH, st); if (f.h >= least - 0.5) break; }
      return f;
    }
    // the item name (with the logo in front of it when there is one)
    function nameRow(y, h, x0, x1) {
      let x = x0;
      if (L.logo && be.logo) {
        const lg = be.logo(Math.round((x1 - x0) * 0.4), h);
        if (lg) { out.push({ kind: 'logo', x, y: Math.round(y), w: lg.w, h: lg.h, item: lg }); x += lg.w + gap; }
      }
      const f = fitName(item.name, x1 - x, h);
      text(f, x, y + Math.max(0, (h - f.h) / 2), { name: true });
    }
    function codeText(y, h, x0, x1, align) {
      const f = be.fit([[String(item.code), 1]], x1 - x0, h, { mono: true });
      text(f, align === 'left' ? x0 : align === 'right' ? x1 - f.w : x0 + (x1 - x0 - f.w) / 2, y);
    }
    function barcodeAt(x0, y0, x1, y1, align, wide) {
      const b = be.barcode(item.code, x1 - x0, y1 - y0, wide ? { wide: true } : undefined);
      if (!b) return null;
      out.push({ kind: 'barcode', x: Math.round(align === 'left' ? x0 : x0 + (x1 - x0 - b.w) / 2), y: Math.round(y0), w: b.w, h: Math.round(y1 - y0), item: b });
      return b;
    }

    /* The rates, as big as possible inside width × maxH. Tries them side by side and one under the other and
       keeps whichever makes them bigger. cols: two equal columns (layouts B and E). inner: room inside a box.
       Returns { h, rows, draw(x, y, color) } — rows: 1 when side by side, 2 when stacked. */
    function ratesBlock(maxH, width, cols, inner) {
      inner = inner || 0;
      // custom: when the bigger rate has to give way, the smaller one keeps the size asked for
      if (CU && list.length > 1) ratio = Math.min(1, Math.max(0.2, want(list[1]) / Math.max(1, maxH - inner * 2)));
      if (!list.length || maxH <= 0) return { h: 0, score: 0, draw() {} };
      if (list.length === 1) {
        const a = be.fit(runsOf(list[0]), width - inner * 2, maxH - inner * 2, BIG);
        return { h: a.h + inner * 2, score: a.h, rows: 1, fits: [a], draw(x, y, c) { text(a, x + (width - a.w) / 2, y + inner, rt(c, list[0].k)); } };
      }
      const cand = [];
      // side by side
      const colW = cols ? Math.round((width - gap * 2) / 2) : 0;
      if (cols) {
        const fa = be.fit(runsOf(list[0]), colW - inner * 2, maxH - inner * 2, BIG);
        let fb = be.fit(runsOf(list[1]), colW - inner * 2, (maxH - inner * 2) * ratio, BIG);
        let a = fa;
        if (ratio === 1) { const hh = Math.min(fa.h, fb.h) / 0.98 * 0.98; a = be.fit(runsOf(list[0]), colW - inner * 2, hh, BIG); fb = be.fit(runsOf(list[1]), colW - inner * 2, hh, BIG); }
        else if (fb.h > a.h * ratio + 0.5) fb = be.fit(runsOf(list[1]), colW - inner * 2, a.h * ratio, BIG);
        const h = Math.max(a.h, fb.h) + inner * 2;
        cand.push({ h, rows: 1, score: Math.min(a.h, fb.h / ratio), fits: [a, fb], colW });
      } else {
        // largest height at which both fit on one line (letters at most as narrow as the rate size allows)
        let lo = 0, hi = maxH, best = null;
        for (let i = 0; i < 20; i++) {
          const h = i === 0 ? hi : (lo + hi) / 2;
          const na = be.fit(runsOf(list[0]), 1e6, h, { bold: true }), nb = be.fit(runsOf(list[1]), 1e6, h * ratio, { bold: true });
          const room = width - mm(2);
          const need = na.w + nb.w;
          if (need * SQ <= room) {
            const k = Math.min(1, room / need);
            best = { a: be.fit(runsOf(list[0]), na.w * k, h, BIG), b: be.fit(runsOf(list[1]), nb.w * k, h * ratio, BIG) };
            if (i === 0) break; lo = h;
          } else hi = h;
          if (hi - lo < 0.5) break;
        }
        if (best) cand.push({ h: Math.max(best.a.h, best.b.h), rows: 1, score: Math.min(best.a.h, best.b.h / ratio), fits: [best.a, best.b] });
      }
      // one under the other, full width
      {
        const lg = Math.max(1, mm(0.5)) + (inner ? mm(0.4) : 0);
        // custom: maxH is the size of the bigger rate, so each line keeps its asked size
        const lineH = CU ? maxH - inner * 2 : (maxH - lg - inner * 4) / (1 + ratio);
        let a = be.fit(runsOf(list[0]), width - inner * 2, lineH, BIG), b = be.fit(runsOf(list[1]), width - inner * 2, lineH * ratio, BIG);
        if (ratio === 1 && Math.abs(a.h - b.h) > 0.5) { const hh = Math.min(a.h, b.h); a = be.fit(runsOf(list[0]), width - inner * 2, hh, BIG); b = be.fit(runsOf(list[1]), width - inner * 2, hh, BIG); }
        cand.push({ h: a.h + b.h + lg + inner * 4, rows: 2, score: Math.min(a.h, b.h / ratio), fits: [a, b], lg });
      }
      // stacking costs a line: only worth it when the rates get clearly bigger (custom: when one line can't
      // give the sizes asked for)
      const pref = CU ? 1.03 : 1.12;
      cand.sort((p, q) => (q.score * (q.rows === 1 ? pref : 1)) - (p.score * (p.rows === 1 ? pref : 1)));
      const c = cand[0];
      const [a, b] = c.fits;
      return {
        h: c.h, score: c.score, rows: c.rows, fits: c.fits, colW: c.colW,
        draw(x, y, color) {
          if (c.rows === 1 && cols) {
            [a, b].forEach((f, i) => text(f, x + i * (c.colW + gap * 2) + (c.colW - f.w) / 2, y + (c.h - f.h) / 2, rt(color, list[i].k)));
          } else if (c.rows === 1) {
            // left one and right one, on the same baseline
            const baseY = y + c.h - Math.max(a.h - a.base, b.h - b.base);
            text(a, x, baseY - a.base, rt(color, list[0].k));
            text(b, x + width - b.w, baseY - b.base, rt(color, list[1].k));
          } else {
            text(a, x + (width - a.w) / 2 * (inner ? 1 : 0), y + inner, rt(color, list[0].k));
            text(b, inner ? x + (width - b.w) / 2 : x + width - b.w, y + a.h + c.lg + inner * 3, rt(color, list[1].k));
          }
        },
      };
    }

    const kind = L.layout || 'A';

    /* F: barcode on the left, the rates on the right, one under the other */
    if (kind === 'F') {
      let lw = 0;
      for (const f of [0.4, 0.45, 0.5, 0.55]) { if (be.barcode(item.code, Math.round(avW * f), H)) { lw = Math.round(avW * f); break; } }
      if (!lw || !list.length) return layoutOne(item, { ...L, layout: 'A' }, be);
      const rx = pad + lw + gap * 2, rw = W - pad - rx;
      let each = CU ? hP : [0.34, 0.4, 0.45, 0.48, 0.5][lvl] * inH;
      let sec = list.length > 1 ? (CU ? want(list[1]) : each * ratio) : 0;
      if (CU) {
        const g2 = (list.length - 1) * mm(1.2);
        if (each + sec + g2 > inH) each = Math.max(sec, inH - sec - g2); // the bigger one gives way first
        if (each + sec + g2 > inH) { const k = (inH - g2) / (each + sec); each *= k; sec *= k; }
      }
      const fits = list.map((x, i) => be.fit(runsOf(x), rw, i ? sec : each, BIG));
      if (!CU && fits.some(f => f.h < H * 0.13)) return layoutOne(item, { ...L, layout: 'A' }, be); // rates too small this way: use A
      const nameH = CU && CU.n ? NAME_MAX : Math.min(NAME_MAX, Math.max(NAME_MIN, inH * 0.16));
      const codeH = CODE_H;
      const bTop = vpad + nameH + mm(0.5), bBot = H - vpad - codeH - mm(0.4);
      if (bBot - bTop < minBar) return layoutOne(item, { ...L, layout: 'A' }, be);
      nameRow(vpad, nameH, pad, pad + lw);
      barcodeAt(pad, bTop, pad + lw, bBot, 'left');
      codeText(bBot + mm(0.4), codeH, pad, pad + lw, 'left');
      out.push({ kind: 'line', x: pad + lw + gap, y: vpad, w: Math.max(1, mm(0.25)), h: inH });
      const tot = fits.reduce((a, f) => a + f.h, 0) + (fits.length - 1) * mm(1.2);
      let y = vpad + (inH - tot) / 2;
      fits.forEach((f, i) => { text(f, rx + (rw - f.w) / 2, y, rt('', list[i].k)); y += f.h + mm(1.2); });
      return out;
    }

    /* G: name, barcode, then the retail rate big on the left and the code + "batch number" on the right */
    if (kind === 'G') {
      let codeLine = !R.batch;
      const leftW = Math.round(avW * (R.batch ? (R.r ? 0.56 : 0) : 1));
      const roomFor = (rowH, nameH) => inH - nameH - mm(0.5) - rowH - mm(0.6) - (codeLine ? CODE_H + mm(0.3) : 0);
      // custom: the retail rate's size, or room for the two code lines at the wholesale size
      let nameH = NAME_MAX, rowH = CU ? Math.max(R.r ? mm(CU.r || CU.w || 5) : 0, R.batch ? mm(CU.w || CU.r || 5) / 0.58 : 0) : inH * RS.share;
      if (roomFor(rowH, nameH) < minBar && lvl >= 3) codeLine = false; // Huge / Biggest: the small code goes first
      if (roomFor(rowH, nameH) < minBar) nameH = NAME_MIN;
      if (roomFor(rowH, nameH) < minBar) rowH = Math.max(mm(2), inH - nameH - mm(0.5) - mm(0.6) - (codeLine ? CODE_H + mm(0.3) : 0) - minBar);
      const shrink = CU ? Math.min(1, rowH / Math.max(R.r ? mm(CU.r || CU.w || 5) : 0, R.batch ? mm(CU.w || CU.r || 5) / 0.58 : 0, 1)) : 1;
      const main = R.r ? be.fit(runsOf(R.r), leftW || avW, CU ? mm(CU.r || CU.w || 5) * shrink : rowH, BIG) : null;
      const lines = R.batch ? [String(item.code), R.batch] : [];
      const rightW = avW - leftW - (leftW ? gap * 2 : 0), lgap = mm(0.3);
      const lf = lines.map((t, i) => be.fit([[t, 1]], rightW, (rowH - lgap) * (i ? 0.58 : 0.42), { mono: true, bold: true, squeeze: Math.max(0.75, SQ) }));
      const blockH = Math.max(main ? main.h : 0, lf.reduce((a, f) => a + f.h, 0) + (lf.length > 1 ? lgap : 0));
      const yB = H - vpad - blockH;
      nameRow(vpad, nameH, pad, W - pad);
      const bTop = vpad + nameH + mm(0.5), bBot = yB - mm(0.6) - (codeLine ? CODE_H + mm(0.3) : 0);
      barcodeAt(pad, bTop, W - pad, bBot);
      if (codeLine) codeText(bBot + mm(0.3), CODE_H, pad, W - pad);
      if (main) text(main, pad, yB + blockH - main.h, rt('', 'r'));
      let y = yB + blockH - lf.reduce((a, f) => a + f.h, 0) - (lf.length > 1 ? lgap : 0);
      lf.forEach((f, i) => { text(f, W - pad - f.w, y, i ? rt('', 'w') : null); y = Math.ceil(y + f.h + lgap); });
      return out;
    }

    /* I: a big barcode across the top (easy to scan), then the rates one under the other in normal-width
       letters: retail on the left, the wholesale code under it on the right. The item name goes in the space
       the retail rate leaves on its line. No small code. */
    if (kind === 'I') {
      // the name in a free space (x0…x1, height h): one line, or two when that makes it bigger; left out
      // when the space is too small to read
      const nameBeside = (x0, x1, y0, h) => {
        const w = x1 - x0, least = mm(1.8);
        if (w < mm(6) || h < least) return;
        const st = { bold: true, squeeze: 0.86 };
        const maxH = Math.min(h, CU && CU.n ? mm(CU.n) : h * 0.72);
        const name = String(item.name).trim();
        const one = be.fit([[name, 1]], w, maxH, st);
        const words = name.split(/\s+/);
        let two = null;
        if (words.length > 1) {
          // split into two lines as even as possible
          let best = null;
          for (let k = 1; k < words.length; k++) {
            const a = words.slice(0, k).join(' '), b = words.slice(k).join(' ');
            const d = Math.abs(a.length - b.length); if (!best || d < best.d) best = { a, b, d };
          }
          const lh = Math.min(maxH, (h - mm(0.3)) / 2);
          const fa = be.fit([[best.a, 1]], w, lh, st), fb = be.fit([[best.b, 1]], w, lh, st);
          two = { fa, fb, h: Math.min(fa.h, fb.h) };
        }
        if (two && two.h > one.h * 1.15 && two.h >= least) {
          const fa = be.fit([[two.fa.parts[0].t, 1]], w, two.h, st), fb = be.fit([[two.fb.parts[0].t, 1]], w, two.h, st);
          const top = y0 + (h - (fa.h + fb.h + mm(0.3))) / 2;
          text(fa, x1 - fa.w, top, { name: true }); text(fb, x1 - fb.w, top + fa.h + mm(0.3), { name: true });
        } else if (one.h >= least) {
          text(one, x1 - one.w, y0 + (h - one.h) / 2, { name: true });
        } else {
          // too long even small: cut it short with …
          const f = fitName(name, w, Math.max(least, maxH));
          const kept = f.parts.map(q => q.t).join('').replace(/…$/, '').replace(/\s+/g, '').length;
          // a name cut to a few letters ("HB…") says nothing: leave it out
          if (kept >= 5 && f.h >= least - 0.5 && f.w <= w + 0.5) text(f, x1 - f.w, y0 + (h - f.h) / 2, { name: true });
        }
      };
      const st = { bold: true, squeeze: CU ? SQ : Math.max(SQ, 0.72) }; // letters stay close to normal width
      const kR = emph === 'wholesale' ? 0.82 : 1, kW = emph === 'retail' ? 0.82 : 1;
      const rows = [R.r && { r: R.r, k: kR, right: false }, R.w && { r: R.w, k: kW, right: !!R.r }].filter(Boolean);
      const lg = mm(0.4);
      // the barcode keeps this much height: with Custom only the scannable minimum (your sizes decide the rest);
      // otherwise a share of the label that gets smaller at bigger Rate sizes
      const barKeep = CU ? minBar : Math.max(minBar, inH * [0.44, 0.4, 0.36, 0.32, 0.28][lvl]);
      const room = inH - barKeep - mm(0.6);
      let fits = [];
      if (rows.length && CU) {
        // custom: each rate at its own size; when together they don't fit, the bigger one gives way first, then both
        const hs = rows.map(x => want(x.r)), gaps = (rows.length - 1) * lg;
        if (hs.length > 1 && hs[0] + hs[1] + gaps > room) { const big = hs[0] >= hs[1] ? 0 : 1; hs[big] = Math.max(hs[1 - big], room - gaps - hs[1 - big]); }
        const tot = hs.reduce((a, b) => a + b, 0) + gaps;
        const k = tot > room ? Math.max(0.1, (room - gaps) / (tot - gaps)) : 1;
        fits = rows.map((x, i) => be.fit(runsOf(x.r), avW, hs[i] * k, st));
      } else if (rows.length) {
        // auto: the rates fill the label like the original labels — both the same size, as big as the room and the
        // label width allow; height they can't use goes to the barcode, so nothing is left empty
        const gaps = (rows.length - 1) * lg, ks = rows.reduce((a, x) => a + x.k, 0);
        const cap = rows.map(x => be.fit(runsOf(x.r), avW, 1e6, st).h / x.k); // tallest across the full width
        const unit = Math.max(mm(2), Math.min((room - gaps) / ks, ...cap));
        fits = rows.map(x => be.fit(runsOf(x.r), avW, unit * x.k, st));
      }
      const blockH = fits.reduce((a, f) => a + f.h, 0) + Math.max(0, fits.length - 1) * lg;
      let y = H - vpad - blockH;
      // thicker bars when they fit (easiest to scan): the barcode may come to 1.4 mm from the sides
      barcodeAt(mm(1.4), vpad, W - mm(1.4), y - mm(0.6), null, true);
      fits.forEach((f, i) => {
        const x = rows.length === 1 ? pad + (avW - f.w) / 2 : rows[i].right ? W - pad - f.w : pad;
        text(f, x, y, rt('', rows[i].r.k));
        // the item name in the space the retail rate leaves on its line, right-aligned like the line below
        if (i === 0 && rows.length > 1 && item.name) nameBeside(x + f.w + gap * 1.5, W - pad, y, f.h);
        y += f.h + lg;
      });
      return out;
    }

    /* A, B, C, D, E, H: name, barcode, code and rates, in different arrangements */
    const bandH = kind === 'H' ? Math.max(mm(3.6), Math.min(mm(7), H * 0.18)) : 0;
    const cols = kind === 'B' || kind === 'E';
    const inner = kind === 'E' ? mm(0.7) : 0;
    const stripPad = kind === 'C' ? mm(0.8) : 0;
    const rateW = kind === 'C' ? W - 2 * pad : avW;
    const nameFull = kind === 'H' ? 0 : NAME_MAX, nameSmall = kind === 'H' ? 0 : (CU && CU.n ? NAME_MAX : NAME_MIN);
    // what can give way so the rates get bigger: at Huge and Biggest the small code under the barcode first
    const plans = lvl >= 3
      ? [[nameFull, CODE_H], [nameFull, 0], [nameSmall, 0]]
      : [[nameFull, CODE_H], [nameSmall, CODE_H], [nameSmall, mm(1.5)]];
    const tryWith = (want, nameH, codeH) => {
      const b = ratesBlock(want + (CU ? inner * 2 : 0), rateW, cols, inner); // custom: the box goes round the asked size
      const bh = b.h + (kind === 'C' && b.h ? stripPad * 2 : 0) + (kind === 'B' && b.h ? mm(0.7) : 0);
      const fixed = (kind === 'H' ? bandH - vpad + mm(0.6) : nameH + mm(0.5)) + (codeH ? codeH + mm(0.3) : 0) + mm(0.6) + bh - (kind === 'C' ? vpad : 0);
      return { blk: b, blkH: bh, nameH, codeH, ok: inH - fixed >= minBar };
    };
    const target = CU ? hP : inH * RS.share;
    let got = null;
    for (const [nh, ch] of plans) { const t = tryWith(target, nh, ch); if (t.ok) { got = t; break; } }
    if (!got) {
      // even the simplest label has no room for rates this big: the biggest that leave the barcode its height
      const [nh, ch] = plans[plans.length - 1];
      let lo = 0, hi = target;
      got = tryWith(0, nh, ch);
      for (let i = 0; i < 16 && hi - lo > 0.5; i++) {
        const mid = (lo + hi) / 2, t = tryWith(mid, nh, ch);
        if (t.ok) { got = t; lo = mid; } else hi = mid;
      }
    }
    const { blk, blkH, nameH, codeH } = got;
    // where things go
    let y0 = vpad, y1 = H - vpad;
    let rateY;
    if (kind === 'D') {
      rateY = y0; y0 += blkH + mm(0.6);
    } else if (kind === 'C') {
      rateY = H - blkH; y1 = rateY - mm(0.6);
    } else {
      rateY = y1 - blkH; y1 = rateY - mm(0.6);
    }
    if (kind === 'H') {
      out.push({ kind: 'rect', x: 0, y: 0, w: W, h: bandH, fill: true });
      const sf = be.fit([[String(L.shop || 'NRRL'), 1]], avW * 0.4, bandH - mm(0.9), { bold: true });
      text(sf, pad, (bandH - sf.h) / 2, col('white'));
      const nf = fitName(item.name, avW - sf.w - gap * 2, bandH - mm(0.9));
      text(nf, W - pad - nf.w, (bandH - nf.h) / 2, { color: 'white', name: true });
      y0 = bandH + mm(0.6);
    } else {
      nameRow(y0, nameH, pad, W - pad);
      y0 += nameH + mm(0.5);
    }
    // the barcode takes the room that is left (not more than half the label; any extra goes around it)
    let barH = y1 - y0 - (codeH ? codeH + mm(0.3) : 0);
    const maxBar = Math.max(minBar, inH * 0.5);
    if (barH > maxBar) { const extra = barH - maxBar; barH = maxBar; y0 += extra / 2; }
    barcodeAt(pad, y0, W - pad, y0 + barH);
    if (codeH) codeText(y0 + barH + mm(0.3), codeH, pad, W - pad);
    // the rates
    if (blk.h) {
      if (kind === 'C') {
        out.push({ kind: 'rect', x: 0, y: Math.round(rateY), w: W, h: H - Math.round(rateY), fill: true });
        blk.draw(pad, rateY + stripPad, 'white');
      } else if (kind === 'B') {
        out.push({ kind: 'line', x: pad, y: Math.round(rateY), w: avW, h: Math.max(1, mm(0.25)) });
        blk.draw(pad, rateY + mm(0.7));
        if (blk.rows === 1 && list.length > 1) out.push({ kind: 'line', x: pad + blk.colW + gap, y: Math.round(rateY + mm(0.7)), w: Math.max(1, mm(0.25)), h: Math.round(blk.h) });
      } else if (kind === 'E') {
        // a box round each rate; the wholesale code's box is filled black
        const fits = blk.fits || [];
        if (blk.rows === 1 && list.length > 1) {
          list.forEach((r, i) => {
            const x = pad + i * (blk.colW + gap * 2), filled = r.k === 'w', f = fits[i];
            out.push({ kind: 'rect', x, y: Math.round(rateY), w: blk.colW, h: Math.round(blk.h), fill: filled, stroke: Math.max(1, mm(0.3)), r: mm(0.8) });
            text(f, x + (blk.colW - f.w) / 2, rateY + (blk.h - f.h) / 2, rt(filled ? 'white' : '', r.k));
          });
        } else {
          let y = rateY;
          list.forEach((r, i) => {
            const f = fits[i], filled = r.k === 'w', h = f.h + inner * 2;
            out.push({ kind: 'rect', x: pad, y: Math.round(y), w: avW, h: Math.round(h), fill: filled, stroke: Math.max(1, mm(0.3)), r: mm(0.8) });
            text(f, pad + (avW - f.w) / 2, y + inner, rt(filled ? 'white' : '', r.k));
            y += h + mm(0.5);
          });
        }
      } else blk.draw(pad, rateY);
    }
    return out;
  }

  /* How big things came out, in mm: { r, w, n, bar } (0 when not on the label). The custom-size controls
     show it, and with sizes asked far too big it gives the biggest that fit (maxSizes). */
  function measure(els, dpm) {
    const r = k => { const t = els.filter(e => e.kind === 'text' && e.which === k); return t.length ? Math.round(Math.max(...t.map(e => e.fit.h)) / dpm * 10) / 10 : 0; };
    const n = els.filter(e => e.kind === 'text' && e.name), b = els.filter(e => e.kind === 'barcode');
    return { r: r('r'), w: r('w'), n: n.length ? Math.round(n[0].fit.h / dpm * 10) / 10 : 0, bar: b.length ? Math.round(b[0].h / dpm * 10) / 10 : 0 };
  }
  // the biggest each text can be on this label (the others kept as they are)
  function maxSizes(item, L, be, cur) {
    const out = {};
    for (const k of ['r', 'w', 'n']) out[k] = measure(layoutOne(item, { ...L, sizes: { ...cur, [k]: 40 } }, be), L.dpm)[k];
    return out;
  }
  const api = { LAYOUTS, EMPHASIS, RATE_SIZES, rateSize, rateHeight, layout, rates, smoothFit, unitShort, plain, measure, maxSizes, customOf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NrrlLabels = api;
})(typeof window !== 'undefined' ? window : this);
