/* Reads priced items (description, unit, qty, unit price) from a BOQ or price schedule.
   Excel (.xlsx), Word (.docx, its tables) and CSV. Runs in the browser, nothing is sent anywhere.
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

  const kind = name => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const canRead = name => ['xlsx', 'xlsm', 'docx', 'csv'].includes(kind(name));
  async function items(file) {
    const k = kind(file.name);
    if (!canRead(file.name)) throw k === 'xls' || k === 'doc' ? `“.${k}” is an old format. Open it and save it as .${k}x, then try again.` : 'Items can be read from Excel (.xlsx), Word (.docx) or CSV files.';
    if (k === 'csv') return pick(csvSheets(await file.text()));
    const buf = await file.arrayBuffer();
    return pick(k === 'docx' ? await docxSheets(buf) : await xlsxSheets(buf));
  }
  root.APC_IMPORT = { items, canRead, _test: { csvSheets, xlsxSheets, docxSheets, itemsOf, toNum } };
})(typeof window !== 'undefined' ? window : globalThis);
