/* Reads priced items (description, unit, qty, unit price) from a BOQ or price schedule.
   Excel (.xlsx), Word (.docx, its tables), PDF (text PDFs, not scans) and CSV. Runs in the browser, nothing is sent anywhere.
   APC_IMPORT.items(file) -> Promise<{ items:[{description,unit,qty,unitPrice}], sheet }>, rejects with a message. */
(function (root) {
  'use strict';
  const td = new TextDecoder();

  /* ---------- zip (xlsx / docx are zip files) ---------- */
  async function inflate(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }
  async function unzip(buf, want) {
    const b = new Uint8Array(buf), dv = new DataView(buf);
    let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw 'This file is damaged or is not a real Excel / Word file.';
    let p = dv.getUint32(e + 16, true); const n = dv.getUint16(e + 10, true); const files = {};
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = td.decode(b.subarray(p + 46, p + 46 + nl));
      if (want(name)) {
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
        const raw = b.subarray(start, start + csize);
        files[name] = td.decode(method === 0 ? raw : await inflate(raw));
      }
      p += 46 + nl + xl + cl;
    }
    return files;
  }
  const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
  const texts = (xml, tag) => { let s = ''; const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'); let m; while ((m = re.exec(xml))) s += unxml(m[1]); return s; };

  /* ---------- Excel ---------- */
  const colNo = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  async function xlsxSheets(buf) {
    const f = await unzip(buf, n => /^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(n));
    const shared = [...(f['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1], 't'));
    const rels = {}; for (const m of (f['xl/_rels/workbook.xml.rels'] || '').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = /Id="([^"]+)"/.exec(m[1])?.[1], t = /Target="([^"]+)"/.exec(m[1])?.[1]; if (id && t) rels[id] = 'xl/' + t.replace(/^\/?xl\//, '').replace(/^\//, '');
    }
    let order = [...(f['xl/workbook.xml'] || '').matchAll(/<sheet\b([^>]*)\/?>/g)].map(m => ({
      name: unxml(/name="([^"]*)"/.exec(m[1])?.[1] || ''), path: rels[/r:id="([^"]+)"/.exec(m[1])?.[1]] }));
    if (!order.length || order.some(s => !f[s.path])) order = Object.keys(f).filter(k => k.startsWith('xl/worksheets/')).sort().map(p => ({ name: p.split('/').pop(), path: p }));
    return order.filter(s => f[s.path]).map(s => {
      const grid = [];
      for (const r of f[s.path].matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const row = [];
        for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1], t = /t="(\w+)"/.exec(c[1])?.[1], inner = c[2] || '';
          const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          const val = t === 's' ? shared[+v] ?? '' : t === 'inlineStr' ? texts(inner, 't') : v != null ? unxml(v) : '';
          row[ref ? colNo(ref) : row.length] = String(val).trim();
        }
        grid.push(Array.from(row, x => x ?? ''));
      }
      return { name: s.name, grid };
    });
  }
  /* ---------- Word: every table ---------- */
  async function docxSheets(buf) {
    const f = await unzip(buf, n => n === 'word/document.xml');
    const doc = f['word/document.xml'] || '';
    return [...doc.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((t, i) => ({ name: 'Table ' + (i + 1),
      grid: [...t[1].matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)].map(r => [...r[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)]
        .map(c => [...c[1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map(p => texts(p[1], 'w:t')).filter(Boolean).join('\n').trim())) }));
  }
  /* ---------- CSV ---------- */
  function csvSheets(text) {
    text = text.replace(/^\ufeff/, ''); const first = text.split(/\r?\n/, 1)[0];
    const d = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    const grid = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true; else if (ch === d) { row.push(cell.trim()); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell.trim()); grid.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell.trim()); grid.push(row); }
    return [{ name: 'CSV', grid }];
  }

  /* ---------- find the items in a table ---------- */
  const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
  const CUR = /^(egp|le|l\.e\.?|usd|us\$|eur|sar|aed|\$|€|ج\.?م\.?|جنيه)|(egp|le|l\.e\.?|usd|eur|sar|aed|\$|€|ج\.?م\.?|جنيه|%)$/i;
  function toNum(s) {
    s = String(s ?? '').trim().replace(/[٠-٩]/g, c => AR.indexOf(c)).replace(/[۰-۹]/g, c => FA.indexOf(c)).replace(/٫/g, '.').replace(/[\s\u00a0]/g, '');
    for (let i = 0; i < 2; i++) s = s.replace(CUR, '');
    if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');            // 2,5 = two and a half
    else s = s.replace(/[٬,](?=\d{3}(\D|$))/g, '');                    // 1,250,000.00
    if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null; const n = Number(s); return Number.isFinite(n) ? n : null;
  }
  const norm = s => String(s || '').toLowerCase().replace(/[\u064b-\u0652]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
  const KEY = {
    desc: /descr|particular|scope|item desc|activity|works?\b|البيان|الوصف|بيان|وصف|الاعمال|الصنف|البند/,
    unit: /^(unit|uom|u\.?o\.?m|units?)\b|^unit$|الوحده|وحده/,
    qty: /qty|q'ty|quantit|الكميه|كميه|العدد/,
    price: /unit ?price|unit ?rate|\brate\b|^price|price\b|سعر الوحده|الفئه|فئه|السعر|سعر/,
    total: /total|amount|value|الاجمالي|اجمالي|القيمه|الجمله|المجموع/,
  };
  const SKIP = /^(sub ?total|total|grand total|vat|tax|discount|net)\b|الاجمالي|اجمالي|المجموع|ضريبه|خصم|الصافي/;
  function headerOf(grid) {
    for (let r = 0; r < Math.min(grid.length, 40); r++) {
      const h = {}; grid[r].forEach((c, i) => {
        const t = norm(c); if (!t || t.length > 40) return;
        if (h.unit === undefined && KEY.unit.test(t) && !KEY.price.test(t)) h.unit = i;
        else if (h.qty === undefined && KEY.qty.test(t)) h.qty = i;
        else if (KEY.total.test(t) && !/unit|الوحده/.test(t)) { if (h.total === undefined) h.total = i; }
        else if (h.price === undefined && KEY.price.test(t)) h.price = i;
        else if (h.desc === undefined && KEY.desc.test(t)) h.desc = i;
      });
      if (h.desc !== undefined && (h.qty !== undefined || h.price !== undefined || h.total !== undefined)) return { row: r, ...h };
    }
    return null;
  }
  function guess(grid) { // no header: the longest text column is the description, the numbers to its right are qty, price, amount
    const w = Math.max(0, ...grid.map(r => r.length)); let best = -1, bl = 0;
    for (let c = 0; c < w; c++) { const l = grid.reduce((a, r) => a + (toNum(r[c]) === null ? String(r[c] || '').length : 0), 0); if (l > bl) { bl = l; best = c; } }
    if (best < 0) return null;
    const nums = []; for (let c = best + 1; c < w; c++) if (grid.filter(r => toNum(r[c]) !== null).length >= Math.max(1, grid.length * .3)) nums.push(c);
    if (!nums.length) return null;
    return { row: -1, desc: best, qty: nums.length > 1 ? nums[0] : undefined, price: nums.length > 1 ? nums[1] : nums[0], total: nums[2] };
  }
  function itemsOf(grid) {
    const h = headerOf(grid) || guess(grid); if (!h) return [];
    const out = [];
    for (let r = h.row + 1; r < grid.length; r++) {
      const row = grid[r], d = String(row[h.desc] ?? '').trim(); if (!d) continue;
      let qty = h.qty !== undefined ? toNum(row[h.qty]) : null, price = h.price !== undefined ? toNum(row[h.price]) : null;
      const total = h.total !== undefined ? toNum(row[h.total]) : null;
      if (SKIP.test(norm(d)) && (qty === null || h.qty === undefined)) continue;
      if (toNum(d) !== null) continue; // a column of numbers, not a description
      if (qty === null && price === null && total === null) continue; // a section heading
      if (price === null && total !== null) price = qty ? total / qty : total;
      if (qty === null) qty = 1;
      out.push({ description: d, unit: h.unit !== undefined ? String(row[h.unit] ?? '').trim() : '', qty, unitPrice: price === null ? '' : Math.round(price * 1e4) / 1e4 });
    }
    return out.slice(0, 200);
  }
  function pick(sheets) {
    let best = { items: [], sheet: '' };
    for (const s of sheets) { const it = itemsOf(s.grid); if (it.length > best.items.length) best = { items: it, sheet: s.name }; }
    return best;
  }

  /* ---------- PDF: the text and where it sits on the page (pdf.js, bundled in vendor/) ---------- */
  const isAr = t => /[\u0600-\u06ff\ufb50-\ufdff\ufe70-\ufeff]/.test(t);
  /* Arabic letters in presentation forms tell their place in the word (alone, end, start, middle).
     A word that starts with an end form was written backwards (in drawing order): turn it around. */
  const FORM = {}; { let c = 0xFE80; for (const n of [1,2,2,2,2,4,2,4,2,4,4,4,4,4,4,2,2,2,2,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,2,2,4,2,2,2,2]) { for (let k = 0; k < n; k++) FORM[c + k] = k; c += n; } }
  function logical(t) {
    const words = t.match(/[\ufe70-\ufeff]{2,}/g); if (!words) return t;
    const back = words.filter(w => FORM[w.codePointAt(0)] === 1 || FORM[w.codePointAt(w.length - 1)] === 2).length;
    if (back * 2 <= words.length) return t;
    return [...t].reverse().join('').replace(/[0-9A-Za-z.,%/:()-]{2,}/g, m => [...m].reverse().join('').replace(/[()]/g, x => x === '(' ? ')' : '('));
  }
  async function pdfLines(buf) {
    const base = (typeof document !== 'undefined' ? document.baseURI : root.APC_BASE) || '';
    const lib = await import(new URL('vendor/pdfjs/pdf.min.js', base).href);
    lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', base).href;
    let doc; try { doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise; }
    catch (e) { throw /password/i.test(e?.name + e?.message) ? 'This PDF is locked with a password.' : 'This PDF could not be opened.'; }
    const lines = []; let off = 0, chars = 0;
    for (let n = 1; n <= Math.min(doc.numPages, 40); n++) {
      const page = await doc.getPage(n), vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent();
      const its = [];
      for (const i of tc.items) { if (!i.str || !i.str.trim()) continue;
        const h = Math.abs(i.transform[3]) || Math.abs(i.height) || 10, x = i.transform[4], w = i.width || i.str.length * h * .5, y = off + vp.height - i.transform[5];
        if (!/\S\s{2,}\S/.test(i.str)) { its.push({ t: isAr(i.str) ? logical(i.str) : i.str, x0: x, x1: x + w, y, h }); continue; }
        const cw = w / i.str.length; let m; const re = /\S+(?: \S+)*/g; // text laid out with runs of spaces: each run is its own cell
        while ((m = re.exec(i.str))) its.push({ t: m[0], x0: x + m.index * cw, x1: x + (m.index + m[0].length) * cw, y, h, brk: true });
      }
      chars += its.reduce((a, i) => a + i.t.trim().length, 0);
      its.sort((a, b) => a.y - b.y || a.x0 - b.x0);
      for (const it of its) { // same line when the baselines are close
        const L = lines.length && lines[lines.length - 1];
        if (L && Math.abs(L.y - it.y) <= Math.min(L.h, it.h) * .45) { L.items.push(it); L.h = Math.max(L.h, it.h); } else lines.push({ y: it.y, h: it.h, items: [it] });
      }
      off += vp.height + 1000;
    }
    if (chars < 15) throw 'This PDF has no text to read (it looks like a scanned picture). Use the Excel or Word copy of it.';
    for (const L of lines) { // words close together make one cell
      L.items.sort((a, b) => a.x0 - b.x0); const ch = [];
      for (const it of L.items) { const c = ch[ch.length - 1];
        if (c && !it.brk && it.x0 - c.x1 < Math.max(c.h, it.h) * .6) { c.parts.push(it); c.x1 = Math.max(c.x1, it.x1); } else ch.push({ x0: it.x0, x1: it.x1, h: it.h, parts: [it] }); }
      L.chunks = ch.map(c => { // Arabic is read right to left; letters drawn one by one are joined, a wider gap is a space
        const ar = c.parts.some(p => isAr(p.t)), ps = ar ? [...c.parts].sort((a, b) => b.x1 - a.x1) : c.parts; let t = '';
        ps.forEach((p, k) => { if (k) { const q = ps[k - 1], gap = ar ? q.x0 - p.x1 : p.x0 - q.x1; t += gap > Math.min(p.h, q.h) * .16 ? ' ' : ''; } t += p.t; });
        return { x0: c.x0, x1: c.x1, t: t.normalize('NFKC').replace(/\s+/g, ' ').trim() }; }).filter(c => c.t);
    }
    return lines.filter(L => L.chunks.length);
  }
  function keyOf(t) { t = norm(t); if (!t || t.length > 40) return '';
    if (KEY.unit.test(t) && !KEY.price.test(t)) return 'unit'; if (KEY.qty.test(t)) return 'qty';
    if (KEY.total.test(t) && !/unit|الوحده/.test(t)) return 'total'; if (KEY.price.test(t)) return 'price'; if (KEY.desc.test(t)) return 'desc'; return ''; }
  const isHead = cols => { const k = cols.map(c => keyOf(c.t)); return k.includes('desc') && (k.includes('qty') || k.includes('price') || k.includes('total')); };
  function mergeLines(a, b) { // a header written on two lines: put the words above each other together
    const cols = a.chunks.map(c => ({ ...c }));
    for (const c of b.chunks) { const o = cols.find(x => Math.min(x.x1, c.x1) - Math.max(x.x0, c.x0) > 0);
      if (o) { o.t += ' ' + c.t; o.x0 = Math.min(o.x0, c.x0); o.x1 = Math.max(o.x1, c.x1); } else cols.push({ ...c }); }
    return cols.sort((x, y) => x.x0 - y.x0);
  }
  function pdfGrid(lines) {
    let hi = -1, cols = null;
    for (let i = 0; i < lines.length && hi < 0; i++) {
      if (isHead(lines[i].chunks)) { hi = i; cols = lines[i].chunks; if (lines[i + 1] && lines[i + 1].y - lines[i].y < lines[i].h * 1.8) { const m = mergeLines(lines[i], lines[i + 1]); if (m.filter(c => keyOf(c.t)).length > cols.filter(c => keyOf(c.t)).length) { cols = m; hi = i + 1; } } }
      else if (lines[i + 1] && lines[i + 1].y - lines[i].y < lines[i].h * 1.8) { const m = mergeLines(lines[i], lines[i + 1]); if (isHead(m)) { hi = i + 1; cols = m; } }
    }
    if (hi < 0) return null;
    const keys = cols.map(c => keyOf(c.t)), dcol = keys.indexOf('desc'), numCols = keys.map((k, i) => ['qty', 'price', 'total'].includes(k) ? i : -1).filter(i => i >= 0);
    const colOf = c => { let best = 0, bo = -Infinity; const cx = (c.x0 + c.x1) / 2;
      cols.forEach((h, i) => { const ov = Math.min(h.x1, c.x1) - Math.max(h.x0, c.x0); const sc = ov > 0 ? ov : -Math.abs((h.x0 + h.x1) / 2 - cx); if (sc > bo) { bo = sc; best = i; } }); return best; };
    const ext = cols.map(c => [c.x0, c.x1]); // how wide each column really is, learned from the cells that sit under its title
    const priced = L => L.chunks.some(c => { const i = colOf(c); return numCols.includes(i) && toNum(c.t) !== null; });
    for (const L of lines.slice(hi + 1)) { const p = priced(L); for (const c of L.chunks) { const hits = cols.map((h, i) => Math.min(h.x1, c.x1) - Math.max(h.x0, c.x0) > 0 ? i : -1).filter(i => i >= 0);
      if (hits.length === 1 && (p || hits[0] === dcol)) { const e = ext[hits[0]]; e[0] = Math.min(e[0], c.x0); e[1] = Math.max(e[1], c.x1); } } }
    const colOf2 = c => { let best = -1, bo = 0; ext.forEach((e, i) => { const ov = Math.min(e[1], c.x1) - Math.max(e[0], c.x0); if (ov > bo) { bo = ov; best = i; } }); return best >= 0 ? best : colOf(c); };
    const rows = lines.slice(hi + 1).map(L => { const cells = cols.map(() => []); L.chunks.forEach(c => cells[colOf2(c)].push(c.t)); return { y: L.y, h: L.h, cells: cells.map(x => x.join(' ')) }; })
      .filter(r => !isHead(r.cells.map(t => ({ t }))));
    const hasNum = r => numCols.some(i => toNum(r.cells[i]) !== null);
    const textOnly = r => !hasNum(r) && r.cells.some(Boolean);
    const near = (a, b) => b.y - a.y <= Math.max(a.h, b.h) * 1.6;
    const py = rows.filter(hasNum).map(r => r.y), gaps = py.slice(1).map((y, i) => y - py[i]).filter(g => g > 0).sort((a, b) => a - b);
    const rowGap = gaps.length ? gaps[gaps.length >> 1] : Infinity; // usual distance from one priced row to the next
    const out = []; // join a description written on several lines to its priced row
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (hasNum(r)) { // description lines just above a row with an empty description belong to it
        if (!r.cells[dcol]) { let j = out.length - 1, d = []; while (j >= 0 && out[j].free && near(out[j], j === out.length - 1 ? r : out[j + 1])) { d.unshift(out[j].cells[dcol]); j--; }
          if (d.length) { out.splice(j + 1); r.cells[dcol] = d.join(' '); } }
        out.push(r); continue;
      }
      if (!textOnly(r)) continue;
      const prev = out[out.length - 1], next = rows[i + 1];
      if (next && hasNum(next) && !next.cells[dcol] && near(r, next)) { out.push({ ...r, free: true }); continue; }
      if (next && hasNum(next) && next.cells[dcol] && r.cells[dcol] && next.y - r.y < rowGap * .8 && (!prev || !near(prev, r) || prev.free)) { next.cells[dcol] = r.cells[dcol] + ' ' + next.cells[dcol]; continue; } // first line of a wrapped description
      if (next && hasNum(next) && next.cells[dcol] && near(r, next) && (!prev || !near(prev, r) || prev.free === undefined && !hasNum(prev))) { out.push({ ...r, free: true }); continue; } // a heading
      if (prev && hasNum(prev) && near(prev, r)) { r.cells.forEach((t, k) => { if (t) prev.cells[k] = (prev.cells[k] ? prev.cells[k] + ' ' : '') + t; }); prev.y = r.y; continue; }
      out.push({ ...r, free: true });
    }
    return [cols.map(c => c.t), ...out.map(r => r.cells)];
  }
  function pdfLooseGrid(lines) { // no header: read each line as  [no.] description [unit] qty price [amount]
    const g = [['Description', 'Unit', 'Qty', 'Unit price', 'Total']];
    for (const L of lines) {
      const ch = L.chunks.map(c => c.t); if (ch.some(isAr)) ch.reverse();
      const nums = []; while (ch.length && toNum(ch[ch.length - 1]) !== null) nums.unshift(toNum(ch.pop()));
      if (ch.length > 1 && toNum(ch[0]) !== null) ch.shift(); else if (ch.length) ch[0] = ch[0].replace(/^\d{1,3}[.)-]?\s+(?=\D)/, '');
      if (nums.length < 2 || !ch.length) continue;
      const unit = ch.length > 1 && ch[ch.length - 1].length <= 8 ? ch.pop() : '';
      let [q, p, t] = nums.slice(-3).length === 3 ? nums.slice(-3) : [nums[nums.length - 2], nums[nums.length - 1], null];
      g.push([ch.join(' '), unit, String(q), String(p), t === null ? '' : String(t)]);
    }
    return g;
  }
  async function pdfSheets(buf) {
    const lines = await pdfLines(buf), g = pdfGrid(lines);
    const a = g ? itemsOf(g) : [];
    return a.length ? [{ name: 'PDF', grid: g }] : [{ name: 'PDF', grid: pdfLooseGrid(lines) }];
  }

  const kind = name => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const canRead = name => ['xlsx', 'xlsm', 'docx', 'csv', 'pdf'].includes(kind(name));
  async function items(file) {
    const k = kind(file.name);
    if (!canRead(file.name)) throw k === 'xls' || k === 'doc' ? `“.${k}” is an old format. Open it and save it as .${k}x, then try again.` : 'Items can be read from Excel (.xlsx), Word (.docx), PDF or CSV files.';
    if (k === 'csv') return pick(csvSheets(await file.text()));
    const buf = await file.arrayBuffer();
    return pick(k === 'docx' ? await docxSheets(buf) : k === 'pdf' ? await pdfSheets(buf) : await xlsxSheets(buf));
  }
  root.APC_IMPORT = { items, canRead, _test: { csvSheets, xlsxSheets, docxSheets, pdfSheets, pdfLines, pdfGrid, itemsOf, toNum } };
})(typeof window !== 'undefined' ? window : globalThis);
