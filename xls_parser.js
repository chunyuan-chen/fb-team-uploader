/**
 * xls_parser.js
 * 純前端零相依 Excel 解析器：
 * 1. 完整支援舊版 OLE2 BIFF8 (.xls) — 專為房仲 Case Study Excel 設計
 * 2. 支援新版 .xlsx (使用瀏覽器原生 DecompressionStream)
 * 3. 內建「地點遮罩至路名」、「第一級行政區萃取」與「Case Study 物件欄位自動萃取」
 */

const XlsParser = (() => {
  /**
   * 萃取台灣第一級行政區（直轄市 / 縣 / 市），供 Marketplace 地點欄位使用
   * 例：桃園市蘆竹區五福一路212號 -> 桃園市；屏東縣里港鄉 -> 屏東縣；新竹市東區 -> 新竹市
   */
  function extractFirstLevelAdmin(addr) {
    if (!addr) return '';
    const cleaned = String(addr).replace(/\s+/g, '').replace(/[（(].*?[）)]/g, '');
    const m = cleaned.match(/^(?:台灣|臺灣)?(台北市|臺北市|新北市|桃園市|台中市|臺中市|台南市|臺南市|高雄市|基隆市|新竹市|嘉義市|新竹縣|苗栗縣|彰化縣|南投縣|雲林縣|嘉義縣|屏東縣|宜蘭縣|花蓮縣|台東縣|臺東縣|澎湖縣|金門縣|連江縣)/);
    if (m) return m[1];
    const mGeneric = cleaned.match(/^(.+?[縣市])/);
    return mGeneric ? mGeneric[1] : cleaned;
  }

  /**
   * 將完整地址遮罩至路名／街名／大道（含段），絕不露出門牌號碼、巷弄、樓層或戶別
   * 例：桃園市蘆竹區五福一路212之2號十一樓(A3-11) -> 桃園市蘆竹區五福一路
   */
  function maskAddressToRoad(addr) {
    if (!addr) return '';
    const cleaned = String(addr).replace(/\s+/g, '').replace(/[（(].*?[）)]/g, '');
    // 優先截取到 路 / 街 / 大道（可選 幾段）
    const mRoad = cleaned.match(/^(.+?(?:[路街]|大道)(?:[一二三四五六七八九十\d]+段)?)/);
    if (mRoad) return mRoad[1];
    // 次選截取到 區 / 鄉 / 鎮 / 市 / 村 / 里
    const mArea = cleaned.match(/^(.+?[區鄉鎮市村里])/);
    if (mArea) return mArea[1];
    // 最後備援：移除數字與巷弄號樓
    return cleaned.replace(/[\d之\-]+(?:巷|弄|號|樓|F|f).*$/i, '');
  }

  /**
   * 解析 OLE2 BIFF8 (.xls) ArrayBuffer -> Map<"r,c", value>
   */
  function parseBiff8Xls(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);

    // 檢查 OLE2 Magic Header: D0 CF 11 E0 A1 B1 1A E1
    const sig = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== sig[i]) throw new Error('非標準 .xls (OLE2) 檔案格式');
    }

    const secShift = view.getUint16(30, true);
    const secSize = 1 << secShift;
    const firstDirSec = view.getUint32(48, true);
    const firstDifatSec = view.getUint32(68, true);
    const numDifatSectors = view.getUint32(72, true);

    // 1. 讀取 DIFAT
    const difat = [];
    for (let i = 0; i < 109; i++) {
      const s = view.getUint32(76 + i * 4, true);
      if (s < 0xFFFFFFFC) difat.push(s);
    }
    let curDifat = firstDifatSec;
    const entriesPerSec = secSize / 4;
    for (let d = 0; d < numDifatSectors && curDifat < 0xFFFFFFFC; d++) {
      const off = (curDifat + 1) * secSize;
      for (let i = 0; i < entriesPerSec - 1; i++) {
        const s = view.getUint32(off + i * 4, true);
        if (s < 0xFFFFFFFC) difat.push(s);
      }
      curDifat = view.getUint32(off + (entriesPerSec - 1) * 4, true);
    }

    // 2. 建立 FAT
    const fat = [];
    for (const s of difat) {
      const off = (s + 1) * secSize;
      for (let i = 0; i < entriesPerSec; i++) {
        if (off + i * 4 + 4 <= bytes.length) {
          fat.push(view.getUint32(off + i * 4, true));
        }
      }
    }

    function readStream(startSec) {
      const chunks = [];
      let s = startSec;
      const visited = new Set();
      while (s < 0xFFFFFFFC && !visited.has(s) && s < fat.length) {
        visited.add(s);
        const off = (s + 1) * secSize;
        chunks.push(bytes.subarray(off, Math.min(off + secSize, bytes.length)));
        s = fat[s];
      }
      const total = chunks.reduce((sum, c) => sum + c.length, 0);
      const out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
      }
      return out;
    }

    // 3. 尋找 Workbook / Book stream
    const dirStream = readStream(firstDirSec);
    const dirView = new DataView(dirStream.buffer, dirStream.byteOffset, dirStream.byteLength);
    let wbStream = null;
    const utf16Decoder = new TextDecoder('utf-16le');

    for (let i = 0; i + 128 <= dirStream.length; i += 128) {
      const nameLen = dirView.getUint16(i + 64, true);
      if (nameLen < 2 || nameLen > 64) continue;
      const name = utf16Decoder.decode(dirStream.subarray(i, i + nameLen - 2));
      if (name.toLowerCase() === 'workbook' || name.toLowerCase() === 'book') {
        const startSec = dirView.getUint32(i + 116, true);
        const size = dirView.getUint32(i + 120, true);
        wbStream = readStream(startSec).subarray(0, size);
        break;
      }
    }

    if (!wbStream) throw new Error('Excel 檔案中找不到 Workbook 資料流');

    // 4. 切分 BIFF8 Records
    const wbView = new DataView(wbStream.buffer, wbStream.byteOffset, wbStream.byteLength);
    const records = [];
    let pos = 0;
    while (pos + 4 <= wbStream.length) {
      const rtype = wbView.getUint16(pos, true);
      const rlen = wbView.getUint16(pos + 2, true);
      const payload = wbStream.subarray(pos + 4, Math.min(pos + 4 + rlen, wbStream.length));
      records.push({ rtype, payload });
      pos += 4 + rlen;
    }

    // 5. 解析 SST (0x00FC) + CONTINUE (0x003C)
    const sst = [];
    for (let idx = 0; idx < records.length; idx++) {
      if (records[idx].rtype !== 0x00FC) continue;
      const chunks = [records[idx].payload];
      let j = idx + 1;
      while (j < records.length && records[j].rtype === 0x003C) {
        chunks.push(records[j].payload);
        j++;
      }

      const firstView = new DataView(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength);
      const numUnique = firstView.getUint32(4, true);
      let chunkIdx = 0;
      let offset = 8;

      function ensureBytes(n) {
        if (chunkIdx < chunks.length && offset + n <= chunks[chunkIdx].length) return;
        chunkIdx++;
        offset = 0;
      }
      function readU8() {
        ensureBytes(1);
        return chunks[chunkIdx][offset++];
      }
      function readU16() {
        ensureBytes(2);
        const v = chunks[chunkIdx][offset] | (chunks[chunkIdx][offset + 1] << 8);
        offset += 2;
        return v;
      }
      function readU32() {
        ensureBytes(4);
        const c = chunks[chunkIdx];
        const v = (c[offset] | (c[offset + 1] << 8) | (c[offset + 2] << 16) | (c[offset + 3] << 24)) >>> 0;
        offset += 4;
        return v;
      }
      function skipBytes(n) {
        let rem = n;
        while (rem > 0 && chunkIdx < chunks.length) {
          const avail = chunks[chunkIdx].length - offset;
          if (rem <= avail) {
            offset += rem;
            rem = 0;
          } else {
            rem -= avail;
            chunkIdx++;
            offset = 0;
          }
        }
      }

      for (let sIdx = 0; sIdx < numUnique && chunkIdx < chunks.length; sIdx++) {
        const cch = readU16();
        const flags = readU8();
        let isUtf16 = Boolean(flags & 0x01);
        const hasExt = Boolean(flags & 0x04);
        const hasRich = Boolean(flags & 0x08);
        const rtRuns = hasRich ? readU16() : 0;
        const extSize = hasExt ? readU32() : 0;

        let str = '';
        let rem = cch;
        while (rem > 0 && chunkIdx < chunks.length) {
          let avail = chunks[chunkIdx].length - offset;
          if (avail <= 0) {
            chunkIdx++;
            if (chunkIdx >= chunks.length) break;
            isUtf16 = Boolean(chunks[chunkIdx][0] & 0x01);
            offset = 1;
            avail = chunks[chunkIdx].length - offset;
          }
          const step = isUtf16 ? 2 : 1;
          const takeChars = Math.min(rem, Math.floor(avail / step));
          if (takeChars <= 0) {
            chunkIdx++;
            if (chunkIdx >= chunks.length) break;
            isUtf16 = Boolean(chunks[chunkIdx][0] & 0x01);
            offset = 1;
            continue;
          }
          const slice = chunks[chunkIdx].subarray(offset, offset + takeChars * step);
          if (isUtf16) {
            str += utf16Decoder.decode(slice);
          } else {
            for (let k = 0; k < slice.length; k++) str += String.fromCharCode(slice[k]);
          }
          offset += takeChars * step;
          rem -= takeChars;
        }
        if (rtRuns) skipBytes(rtRuns * 4);
        if (extSize) skipBytes(extSize);
        sst.push(str);
      }
      break;
    }

    function decodeRK(rk) {
      const isDiv100 = Boolean(rk & 0x01);
      const isInt = Boolean(rk & 0x02);
      let val;
      if (isInt) {
        val = (rk >> 2);
      } else {
        const buf = new ArrayBuffer(8);
        const dv = new DataView(buf);
        dv.setUint32(0, 0, true);
        dv.setUint32(4, rk & 0xFFFFFFFC, true);
        val = dv.getFloat64(0, true);
      }
      return isDiv100 ? val / 100 : val;
    }

    // 6. 解析第一個工作表儲存格
    const cells = new Map();
    let bofCount = 0;
    let lastFormulaKey = null;

    for (const { rtype, payload } of records) {
      if (rtype === 0x0809) {
        bofCount++;
        if (bofCount > 2) break;
        continue;
      }
      if (bofCount !== 2) continue;

      const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

      if (rtype === 0x00FD && payload.length >= 10) {
        const r = pv.getUint16(0, true);
        const c = pv.getUint16(2, true);
        const idx = pv.getUint32(6, true);
        if (idx < sst.length) cells.set(`${r},${c}`, sst[idx]);
      } else if (rtype === 0x0203 && payload.length >= 14) {
        const r = pv.getUint16(0, true);
        const c = pv.getUint16(2, true);
        cells.set(`${r},${c}`, pv.getFloat64(6, true));
      } else if (rtype === 0x027E && payload.length >= 10) {
        const r = pv.getUint16(0, true);
        const c = pv.getUint16(2, true);
        cells.set(`${r},${c}`, decodeRK(pv.getUint32(6, true)));
      } else if (rtype === 0x00BD && payload.length >= 6) {
        const r = pv.getUint16(0, true);
        const cFirst = pv.getUint16(2, true);
        const cLast = pv.getUint16(payload.length - 2, true);
        let p = 4;
        for (let c = cFirst; c <= cLast && p + 6 <= payload.length - 2; c++) {
          cells.set(`${r},${c}`, decodeRK(pv.getUint32(p + 2, true)));
          p += 6;
        }
      } else if (rtype === 0x0006 && payload.length >= 20) {
        const r = pv.getUint16(0, true);
        const c = pv.getUint16(2, true);
        if (payload[12] === 0xFF && payload[13] === 0xFF) {
          lastFormulaKey = payload[6] === 0 ? `${r},${c}` : null;
        } else {
          cells.set(`${r},${c}`, pv.getFloat64(6, true));
          lastFormulaKey = null;
        }
      } else if (rtype === 0x0207 && lastFormulaKey) {
        const cch = pv.getUint16(0, true);
        const isUtf16 = Boolean(payload[2] & 0x01);
        const slice = payload.subarray(3, 3 + cch * (isUtf16 ? 2 : 1));
        const str = isUtf16 ? utf16Decoder.decode(slice) : new TextDecoder('latin1').decode(slice);
        cells.set(lastFormulaKey, str);
        lastFormulaKey = null;
      }
    }

    return cells;
  }

  /**
   * 簡易 .xlsx 解析器（支援 ZIP Deflate + sharedStrings.xml + sheet1.xml）
   */
  async function parseXlsx(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const entries = {};

    // 掃描 ZIP End of Central Directory (0x06054b50)
    let eocdPos = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new Error('無效的 .xlsx (ZIP) 檔案');

    const cdCount = view.getUint16(eocdPos + 10, true);
    let cdOff = view.getUint32(eocdPos + 16, true);
    const utf8 = new TextDecoder('utf-8');

    for (let i = 0; i < cdCount; i++) {
      if (view.getUint32(cdOff, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOff + 10, true);
      const compSize = view.getUint32(cdOff + 20, true);
      const nameLen = view.getUint16(cdOff + 28, true);
      const extraLen = view.getUint16(cdOff + 30, true);
      const commentLen = view.getUint16(cdOff + 32, true);
      const localOff = view.getUint32(cdOff + 42, true);
      const name = utf8.decode(bytes.subarray(cdOff + 46, cdOff + 46 + nameLen));
      cdOff += 46 + nameLen + extraLen + commentLen;

      if (name === 'xl/sharedStrings.xml' || name === 'xl/worksheets/sheet1.xml') {
        const lNameLen = view.getUint16(localOff + 26, true);
        const lExtraLen = view.getUint16(localOff + 28, true);
        const dataStart = localOff + 30 + lNameLen + lExtraLen;
        const compData = bytes.subarray(dataStart, dataStart + compSize);
        if (method === 0) {
          entries[name] = utf8.decode(compData);
        } else if (method === 8) {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(compData);
          writer.close();
          const decompBuf = await new Response(ds.readable).arrayBuffer();
          entries[name] = utf8.decode(decompBuf);
        }
      }
    }

    const domParser = new DOMParser();
    const sharedStrings = [];
    if (entries['xl/sharedStrings.xml']) {
      const doc = domParser.parseFromString(entries['xl/sharedStrings.xml'], 'application/xml');
      doc.querySelectorAll('si').forEach((si) => {
        sharedStrings.push(si.textContent || '');
      });
    }

    const cells = new Map();
    if (entries['xl/worksheets/sheet1.xml']) {
      const doc = domParser.parseFromString(entries['xl/worksheets/sheet1.xml'], 'application/xml');
      doc.querySelectorAll('c').forEach((cEl) => {
        const ref = cEl.getAttribute('r') || '';
        const m = ref.match(/^([A-Z]+)(\d+)$/);
        if (!m) return;
        let col = 0;
        for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
        col -= 1;
        const row = parseInt(m[2], 10) - 1;
        const t = cEl.getAttribute('t');
        const vEl = cEl.querySelector('v');
        const isEl = cEl.querySelector('is');
        let val = '';
        if (t === 's' && vEl) {
          val = sharedStrings[parseInt(vEl.textContent, 10)] || '';
        } else if (t === 'inlineStr' && isEl) {
          val = isEl.textContent || '';
        } else if (vEl) {
          const num = Number(vEl.textContent);
          val = Number.isNaN(num) ? vEl.textContent : num;
        }
        if (val !== '') cells.set(`${row},${col}`, val);
      });
    }
    return cells;
  }

  /**
   * 從解析後的儲存格 Map 萃取「Case Study」所有房仲核心欄位
   */
  function extractCaseStudy(cells) {
    // 依列分組方便水平搜尋
    const rowsMap = new Map();
    for (const [key, val] of cells.entries()) {
      const [r, c] = key.split(',').map(Number);
      if (!rowsMap.has(r)) rowsMap.set(r, []);
      rowsMap.get(r).push({ c, val });
    }
    for (const arr of rowsMap.values()) {
      arr.sort((a, b) => a.c - b.c);
    }

    const cleanStr = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

    // 找標籤右側第一個有效值
    function findRightOfLabel(labelPatterns, maxColDist = 8, numericOnly = false) {
      for (const [, rowCells] of rowsMap.entries()) {
        for (let i = 0; i < rowCells.length; i++) {
          const txt = cleanStr(rowCells[i].val).replace(/\s/g, '');
          if (labelPatterns.some((p) => txt === p || txt.startsWith(p))) {
            const labelCol = rowCells[i].c;
            for (let j = i + 1; j < rowCells.length; j++) {
              if (rowCells[j].c - labelCol > maxColDist) break;
              const v = rowCells[j].val;
              const s = cleanStr(v);
              if (!s) continue;
              if (numericOnly) {
                const n = Number(String(v).replace(/[^\d.]/g, ''));
                if (!Number.isNaN(n) && n > 0) return n;
              } else {
                return s;
              }
            }
          }
        }
      }
      return '';
    }

    const title = findRightOfLabel(['案名']);
    const rawAddress = findRightOfLabel(['物件地址', '地址']);
    const location = maskAddressToRoad(rawAddress);
    const adminCity = extractFirstLevelAdmin(rawAddress || location);
    const totalPriceWan = findRightOfLabel(['總價'], 8, true); // 單位：萬
    const totalPing = findRightOfLabel(['總建坪', '建坪'], 8, true);
    const indoorPing = findRightOfLabel(['室內'], 6, true);
    const community = findRightOfLabel(['社區名稱'], 6);
    const builder = findRightOfLabel(['建設公司'], 6);
    const district = findRightOfLabel(['商圈:', '商圈'], 6);
    const park = findRightOfLabel(['公園:', '公園'], 6);
    const market = findRightOfLabel(['市場:', '市場'], 6);
    const mgmtFee = findRightOfLabel(['管理費:', '管理費'], 6, true);

    // 解析格局（房 / 廳 / 衛 / 陽台）
    let bedrooms = '', livingRooms = '', bathrooms = '', balconies = '';
    for (const [, rowCells] of rowsMap.entries()) {
      const idx = rowCells.findIndex((x) => cleanStr(x.val).startsWith('格局'));
      if (idx >= 0) {
        const startCol = rowCells[idx].c;
        const slice = rowCells.filter((x) => x.c > startCol && x.c <= startCol + 12);
        for (let k = 0; k < slice.length - 1; k++) {
          const val = slice[k].val;
          const unit = cleanStr(slice[k + 1].val);
          if (typeof val === 'number' || /^\d+(\.\d+)?$/.test(cleanStr(val))) {
            const n = String(Math.round(Number(val)));
            if (unit.includes('房')) bedrooms = n;
            else if (unit.includes('廳')) livingRooms = n;
            else if (unit.includes('衛')) bathrooms = n;
            else if (unit.includes('陽台')) balconies = n;
          }
        }
        break;
      }
    }

    // 檢查是否有車位與車位類型
    let parkingInfo = '';
    for (const [, rowCells] of rowsMap.entries()) {
      for (let i = 0; i < rowCells.length - 1; i++) {
        if (cleanStr(rowCells[i].val) === '■') {
          const nextTxt = cleanStr(rowCells[i + 1].val);
          if (nextTxt.includes('平面式車位') || nextTxt.includes('平面')) parkingInfo = '平面車位';
          else if (nextTxt.includes('機械塔式')) parkingInfo = '機械塔式車位';
          else if (nextTxt.includes('機械')) parkingInfo = '機械車位';
        }
      }
    }

    // 萃取「訴求重點」下方的所有條列（直到 店長： / 專員： / 電話： 為止）
    const highlights = [];
    let highlightRow = -1, highlightCol = -1;
    for (const [r, rowCells] of rowsMap.entries()) {
      const found = rowCells.find((x) => cleanStr(x.val).replace(/\s/g, '').includes('訴求重點'));
      if (found) {
        highlightRow = r;
        highlightCol = found.c;
        break;
      }
    }
    if (highlightRow >= 0) {
      const sortedRows = Array.from(rowsMap.keys()).filter((r) => r > highlightRow).sort((a, b) => a - b);
      for (const r of sortedRows) {
        const rowCells = rowsMap.get(r);
        const matchCell = rowCells.find((x) => Math.abs(x.c - highlightCol) <= 2);
        if (!matchCell) continue;
        const txt = cleanStr(matchCell.val);
        if (!txt) continue;
        if (/^(店長|專員|電話|承辦)/.test(txt)) break;
        highlights.push(txt);
      }
    }

    // 總價轉為元（供 Marketplace 數字欄使用）
    const priceYuan = totalPriceWan ? String(Math.round(totalPriceWan * 10000)) : '';

    // 組合乾淨、不露門牌的精選物件文案
    const bodyLines = [];
    if (title) bodyLines.push(`🏡 【${title}】`);
    if (location) bodyLines.push(`📍 位置：${location}`);
    if (totalPriceWan) bodyLines.push(`💰 開價：${totalPriceWan.toLocaleString()} 萬`);
    if (totalPing) {
      const indoorStr = indoorPing ? `（室內約 ${indoorPing} 坪）` : '';
      bodyLines.push(`📐 總建坪：${totalPing} 坪${indoorStr}`);
    }
    const layoutParts = [];
    if (bedrooms) layoutParts.push(`${bedrooms}房`);
    if (livingRooms) layoutParts.push(`${livingRooms}廳`);
    if (bathrooms) layoutParts.push(`${bathrooms}衛`);
    if (balconies) layoutParts.push(`${balconies}陽台`);
    if (layoutParts.length) bodyLines.push(`🏠 格局：${layoutParts.join('')}`);
    if (parkingInfo) bodyLines.push(`🚗 車位：${parkingInfo}`);
    if (community || builder) {
      const cb = [community, builder].filter(Boolean).join('｜');
      bodyLines.push(`🏢 社區／建商：${cb}`);
    }
    if (mgmtFee) bodyLines.push(`💳 管理費：${Math.round(mgmtFee).toLocaleString()} 元/月`);

    const envParts = [district, park, market].filter(Boolean);
    if (envParts.length) bodyLines.push(`🌳 周邊機能：${envParts.join('、')}`);

    if (highlights.length) {
      bodyLines.push('');
      bodyLines.push('✨ 物件亮點：');
      highlights.forEach((h) => bodyLines.push(`✅ ${h}`));
    }

    return {
      title,
      price: priceYuan,
      priceWan: totalPriceWan ? String(totalPriceWan) : '',
      area: totalPing ? String(totalPing) : '',
      bedrooms,
      bathrooms,
      location, // 已遮罩到路名！
      adminCity, // 第一級行政區（縣／市）
      body: bodyLines.join('\n')
    };
  }

  async function parseExcelFile(file) {
    const buffer = await file.arrayBuffer();
    const isXlsx = /\.xlsx$/i.test(file.name);
    const cells = isXlsx ? await parseXlsx(buffer) : parseBiff8Xls(buffer);
    return extractCaseStudy(cells);
  }

  return {
    parseExcelFile,
    maskAddressToRoad,
    extractFirstLevelAdmin
  };
})();

if (typeof window !== 'undefined') {
  window.XlsParser = XlsParser;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = XlsParser;
}
