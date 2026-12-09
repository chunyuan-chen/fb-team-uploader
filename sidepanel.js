/**
 * sidepanel.js (v3.1)
 * 1. 本機物件資料夾讀取（Case Study Excel / txt / 資料夾名稱備援）＋低記憶體壓縮（主圖最長邊 1280px Blob + 160px 縮圖）
 * 2. 照片二進位統一存於 IndexedDB (MediaStore)，chrome.storage.local 僅保存輕量引用，徹底解決 64MiB 與記憶體爆炸問題
 * 3. 支援 B1 一鍵掃描已加入社團（預設未勾選，由夥伴自行挑選）、多物件交錯輪播與即時儀表板
 * 4. 支援 C1/C2 紀錄篩選、7天刪文倒數、賀成交下架一條龍、C3 遠端規則更新
 */

(() => {
  const MAX_FOLDER_IMAGES = 50;
  const MP_SALE_PHOTO_LIMIT = 10;
  const DEFAULT_REMOTE_SELECTORS_URL = 'https://raw.githubusercontent.com/chunyuan-chen/fb-team-uploader/main/selectors.json';

  const el = (id) => document.getElementById(id);

  const SVG_STAR = '<svg class="ico-xs" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" /></svg>';
  const SVG_CLOSE = '<svg class="ico-xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>';
  const SVG_TRASH = '<svg class="ico-xs" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>';
  const SVG_HOME = '<svg class="ico-xs" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>';
  const SVG_CHAT = '<svg class="ico-xs" viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" /></svg>';
  const SVG_CHECK_CIRCLE = '<svg class="ico-sm" viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>';
  const SVG_CLOCK = '<svg class="ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></svg>';
  const SVG_PRICE = '<svg class="ico-xs" viewBox="0 0 24 24"><line x1="12" y1="1" x2="12" y2="23" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>';
  const SVG_COMMENT = '<svg class="ico-xs" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>';
  const SVG_AWARD = '<svg class="ico-xs" viewBox="0 0 24 24"><circle cx="12" cy="8" r="7" /><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88" /></svg>';

  let currentDraft = {
    id: 'draft_current',
    folderName: '',
    parsed: {
      title: '',
      price: '',
      priceWan: '',
      area: '',
      bedrooms: '',
      bathrooms: '',
      location: '',
      roadAddress: '',
      body: ''
    },
    images: [],
    appendCard: true,
    mpMode: 'sale',
    fullTextOverride: null
  };

  let propertyLibrary = [];
  let savedGroups = [];
  let groupPostLog = {};
  let groupIssuesLog = [];
  let dailyStats = { dayKey: '', count: 0 };
  let rotationSettings = RotationCore.sanitizeOptions({});
  let selectedRotationPropIds = new Set(['__current__']);
  let profileData = { name: '', phone: '', line: '', company: '', footer: '' };
  let customTemplates = { openers: [], closers: [] };
  let dragSrcIdx = null;
  let draftSaveTimer = null;
  let countdownInterval = null;
  let latestRotationState = null;
  let draftThumbCache = new Map();
  let draftObjectUrls = [];

  // --- Tabs ---
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      el(`tab-${btn.dataset.tab}`)?.classList.add('active');
      if (btn.dataset.tab === 'groups') {
        renderRotationPropertyList();
        renderGroupList();
      }
      if (btn.dataset.tab === 'records') {
        renderRecords();
      }
    });
  });

  // --- 通用輔助 ---
  function naturalSort(a, b) {
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  }

  function clearDraftThumbCache() {
    for (const url of draftObjectUrls) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    draftObjectUrls = [];
    draftThumbCache.clear();
  }

  async function hydrateDraftThumbs(imageRefs = []) {
    if (!Array.isArray(imageRefs) || imageRefs.length === 0) return;
    const missingIds = imageRefs
      .map((x) => x?.id)
      .filter((id) => id && !draftThumbCache.has(id));
    if (missingIds.length === 0) return;

    const thumbs = await MediaStore.getThumbsByIds(missingIds);
    for (const t of thumbs) {
      if (t.thumbDataUrl) {
        draftThumbCache.set(t.id, t.thumbDataUrl);
      } else {
        const fullRec = await MediaStore.getImageById(t.id);
        if (fullRec?.blob) {
          const objUrl = URL.createObjectURL(fullRec.blob);
          draftObjectUrls.push(objUrl);
          draftThumbCache.set(t.id, objUrl);
        }
      }
    }
  }

  // v3.1: 產生 1280px 二進位 Blob 主圖與 160px 小縮圖，直接寫入 IndexedDB 避免佔用記憶體
  function compressImageToRecord(file, ownerId = '__current__', maxDim = 1280, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const srcUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = async () => {
        try {
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);

          // 產出 160px 極小縮圖供側邊欄預覽
          const thumbMax = 160;
          let tw = w;
          let th = h;
          if (tw > thumbMax || th > thumbMax) {
            if (tw >= th) {
              th = Math.round((th * thumbMax) / tw);
              tw = thumbMax;
            } else {
              tw = Math.round((tw * thumbMax) / th);
              th = thumbMax;
            }
          }
          const tCanvas = document.createElement('canvas');
          tCanvas.width = tw;
          tCanvas.height = th;
          tCanvas.getContext('2d').drawImage(canvas, 0, 0, tw, th);
          const thumbDataUrl = tCanvas.toDataURL('image/jpeg', 0.6);

          URL.revokeObjectURL(srcUrl);

          const blob = await new Promise((resBlob) => {
            canvas.toBlob((b) => resBlob(b), 'image/jpeg', quality);
          });
          if (!blob) throw new Error(`無法壓縮圖片：${file.name}`);

          const cleanName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
          const id = MediaStore.genImageId('img');
          await MediaStore.putImage({
            id,
            ownerId,
            name: cleanName,
            type: 'image/jpeg',
            blob,
            thumbDataUrl,
            size: blob.size,
            createdAt: Date.now()
          });

          resolve({
            ref: { id, name: cleanName, type: 'image/jpeg' },
            thumbDataUrl
          });
        } catch (err) {
          try { URL.revokeObjectURL(srcUrl); } catch {}
          reject(err);
        }
      };
      img.onerror = () => {
        try { URL.revokeObjectURL(srcUrl); } catch {}
        reject(new Error(`無法讀取圖片：${file.name}`));
      };
      img.src = srcUrl;
    });
  }

  function buildCardText(prof) {
    if (!prof) return '';
    const lines = [];
    if (prof.footer) {
      lines.push(prof.footer.trim());
      lines.push('');
    }
    if (prof.name) lines.push(`👤 承辦人：${prof.name}`);
    if (prof.phone) lines.push(`📞 賞屋專線：${prof.phone}`);
    if (prof.line) lines.push(`💬 LINE ID：${prof.line}`);
    if (prof.company) lines.push(`🏢 ${prof.company}`);
    if (lines.length === 0) return '';
    return `\n\n━━━━━━━━━━━━━━\n${lines.join('\n')}`;
  }

  function composeFullText(body, appendCard) {
    const cleanBody = (body || '').trim();
    if (!appendCard) return cleanBody;
    return cleanBody + buildCardText(profileData);
  }

  function showUploadLog(msg, isError = false) {
    const box = el('uploadLog');
    box.classList.remove('hidden');
    box.classList.toggle('is-anomaly', Boolean(isError));
    box.textContent = msg;
  }

  function scheduleSaveDraft() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      chrome.storage.local.set({ activeDraft: currentDraft }).catch(() => {});
    }, 300);
  }

  // --- 解析資料夾名稱與 .txt 備援 ---
  function parseFolderNameFallback(folderName) {
    const parts = folderName.split(/[-_]/).map((s) => s.trim()).filter(Boolean);
    let price = '';
    let priceWan = '';
    let title = folderName;
    let rawAddr = '';

    for (const p of parts) {
      const mWan = p.match(/(\d+(?:\.\d+)?)\s*萬/);
      const mCodePrice = p.match(/^[A-Za-z]?(\d{3,5})$/);
      if (mWan) {
        priceWan = mWan[1];
        price = String(Math.round(Number(mWan[1]) * 10000));
      } else if (!price && mCodePrice) {
        priceWan = mCodePrice[1];
        price = String(Math.round(Number(mCodePrice[1]) * 10000));
      } else if (/[路街大道區鄉鎮市縣]/.test(p) && !rawAddr) {
        rawAddr = p;
      } else if (p.length >= 4 && title === folderName) {
        title = p;
      }
    }
    const roadAddress = XlsParser.maskAddressToRoad(rawAddr);
    const adminCity = XlsParser.extractFirstLevelAdmin(rawAddr || roadAddress);
    return {
      title,
      price,
      priceWan,
      area: '',
      bedrooms: '',
      bathrooms: '',
      location: adminCity,
      roadAddress,
      body: `🏡 【${title}】\n${roadAddress ? `📍 位置：${roadAddress}\n` : ''}${priceWan ? `💰 開價：${Number(priceWan).toLocaleString()} 萬\n` : ''}`
    };
  }

  function parseTextFileContent(txt) {
    const getField = (keys) => {
      for (const k of keys) {
        const re = new RegExp(`^${k}[：:](.+)$`, 'm');
        const m = txt.match(re);
        if (m) return m[1].trim();
      }
      return '';
    };
    const title = getField(['標題', '案名']);
    const rawPrice = getField(['價格', '總價', '開價']);
    let price = '';
    let priceWan = '';
    if (rawPrice) {
      if (rawPrice.includes('萬')) {
        const n = Number(rawPrice.replace(/[^\d.]/g, ''));
        if (n) {
          priceWan = String(n);
          price = String(Math.round(n * 10000));
        }
      } else {
        const n = Number(rawPrice.replace(/[^\d.]/g, ''));
        if (n) {
          price = String(Math.round(n));
          priceWan = n >= 10000 ? String(Math.round(n / 10000)) : String(n);
        }
      }
    }
    const area = getField(['坪數', '總建坪']).replace(/[^\d.]/g, '');
    const rawAddr = getField(['地址', '位置', '地點']);
    const roadAddress = XlsParser.maskAddressToRoad(rawAddr);
    const location = XlsParser.extractFirstLevelAdmin(rawAddr || roadAddress);
    const bodyMatch = txt.match(/文案[：:]\s*([\s\S]*)$/);
    const body = bodyMatch ? bodyMatch[1].trim() : txt.trim();
    return { title, price, priceWan, area, bedrooms: '', bathrooms: '', location, roadAddress, body };
  }

  // --- 渲染 Tab 1 UI ---
  function syncDraftToUI() {
    const hasContent = Boolean(currentDraft.parsed.title || currentDraft.images.length > 0 || currentDraft.parsed.body || currentDraft.fullTextOverride);
    el('previewArea').classList.toggle('hidden', !hasContent);
    el('btnFillMarketplace').disabled = !hasContent;
    el('btnFillCurrentGroup').disabled = !hasContent;

    el('fieldTitle').value = currentDraft.parsed.title || '';
    el('fieldPrice').value = currentDraft.parsed.price || '';
    el('fieldLocation').value = currentDraft.parsed.location || '';
    el('fieldArea').value = currentDraft.parsed.area || '';
    el('chkAppendCard').checked = currentDraft.appendCard !== false;

    const modeRadio = document.querySelector(`input[name="mpMode"][value="${currentDraft.mpMode || 'sale'}"]`);
    if (modeRadio) modeRadio.checked = true;

    const fullText = currentDraft.fullTextOverride !== null
      ? currentDraft.fullTextOverride
      : composeFullText(currentDraft.parsed.body, currentDraft.appendCard !== false);
    el('fieldFullText').value = fullText;

    renderThumbs();
    renderRotationPropertyList();
  }

  function renderThumbs() {
    const grid = el('thumbGrid');
    grid.innerHTML = '';
    const count = currentDraft.images.length;
    el('imgCountBadge').textContent = `${count} 張`;
    el('photoLimitNotice').classList.toggle('hidden', count <= MP_SALE_PHOTO_LIMIT);

    currentDraft.images.forEach((img, idx) => {
      const item = document.createElement('div');
      item.className = 'thumb-item' + (idx === 0 ? ' is-cover' : '');
      item.draggable = true;
      item.dataset.idx = idx;

      const thumbSrc = draftThumbCache.get(img.id) || img.dataUrl || '';
      item.innerHTML = `
        <img src="${thumbSrc}" alt="${img.name}" />
        <button type="button" class="thumb-star" title="設為首圖">${SVG_STAR}</button>
        <button type="button" class="thumb-del" title="刪除此照片">${SVG_CLOSE}</button>
        <span class="thumb-idx">${idx === 0 ? '首圖' : `#${idx + 1}`}</span>
      `;

      item.querySelector('.thumb-del').addEventListener('click', (e) => {
        e.stopPropagation();
        const [removed] = currentDraft.images.splice(idx, 1);
        if (removed?.id) {
          draftThumbCache.delete(removed.id);
          MediaStore.deleteImageById(removed.id).catch(() => {});
        }
        renderThumbs();
        scheduleSaveDraft();
      });

      item.querySelector('.thumb-star').addEventListener('click', (e) => {
        e.stopPropagation();
        if (idx === 0) return;
        const [picked] = currentDraft.images.splice(idx, 1);
        currentDraft.images.unshift(picked);
        renderThumbs();
        scheduleSaveDraft();
      });

      item.addEventListener('dragstart', () => { dragSrcIdx = idx; });
      item.addEventListener('dragover', (e) => { e.preventDefault(); });
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        if (dragSrcIdx === null || dragSrcIdx === idx) return;
        const [moved] = currentDraft.images.splice(dragSrcIdx, 1);
        currentDraft.images.splice(idx, 0, moved);
        dragSrcIdx = null;
        renderThumbs();
        scheduleSaveDraft();
      });

      grid.appendChild(item);
    });
  }

  function buildPayloadFromUI() {
    const mode = document.querySelector('input[name="mpMode"]:checked')?.value || 'sale';
    const fullText = el('fieldFullText').value.trim();
    const price = el('fieldPrice').value.trim();
    return {
      mode,
      parsed: {
        ...currentDraft.parsed,
        title: el('fieldTitle').value.trim(),
        price,
        priceWan: price ? String(Math.round(Number(price) / 10000)) : currentDraft.parsed.priceWan,
        location: el('fieldLocation').value.trim(),
        area: el('fieldArea').value.trim()
      },
      fullText,
      images: currentDraft.images
    };
  }

  // 監聽 Tab 1 表單輸入並即時儲存草稿
  ['fieldTitle', 'fieldPrice', 'fieldLocation', 'fieldArea'].forEach((fid) => {
    el(fid).addEventListener('input', () => {
      currentDraft.parsed.title = el('fieldTitle').value.trim();
      currentDraft.parsed.price = el('fieldPrice').value.trim();
      currentDraft.parsed.location = el('fieldLocation').value.trim();
      currentDraft.parsed.area = el('fieldArea').value.trim();
      scheduleSaveDraft();
      renderRotationPropertyList();
    });
  });

  el('fieldFullText').addEventListener('input', () => {
    currentDraft.fullTextOverride = el('fieldFullText').value;
    scheduleSaveDraft();
  });

  el('btnCopyFullText')?.addEventListener('click', async () => {
    const txt = el('fieldFullText').value;
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      const btn = el('btnCopyFullText');
      const labelSpan = btn.querySelector('span');
      if (labelSpan) {
        labelSpan.textContent = '已複製';
        setTimeout(() => { labelSpan.textContent = '複製'; }, 1500);
      }
    } catch {}
  });

  el('chkAppendCard').addEventListener('change', () => {
    currentDraft.appendCard = el('chkAppendCard').checked;
    currentDraft.fullTextOverride = null;
    el('fieldFullText').value = composeFullText(currentDraft.parsed.body, currentDraft.appendCard);
    scheduleSaveDraft();
  });

  document.querySelectorAll('input[name="mpMode"]').forEach((r) => {
    r.addEventListener('change', () => {
      currentDraft.mpMode = r.value;
      scheduleSaveDraft();
    });
  });

  el('addPhotoInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    el('folderStatus').textContent = `正在壓縮新增 ${files.length} 張照片...`;
    for (const f of files) {
      if (currentDraft.images.length >= MAX_FOLDER_IMAGES) break;
      try {
        const { ref, thumbDataUrl } = await compressImageToRecord(f, '__current__');
        currentDraft.images.push(ref);
        draftThumbCache.set(ref.id, thumbDataUrl);
      } catch (err) {
        console.warn(err);
      }
    }
    el('folderStatus').textContent = `目前共 ${currentDraft.images.length} 張照片`;
    syncDraftToUI();
    scheduleSaveDraft();
    e.target.value = '';
  });

  el('btnClearPhotos').addEventListener('click', async () => {
    if (currentDraft.images.length === 0) return;
    if (!confirm('確定要清空目前載入的所有照片嗎？')) return;
    await MediaStore.deleteImagesByOwner('__current__').catch(() => {});
    clearDraftThumbCache();
    currentDraft.images = [];
    renderThumbs();
    scheduleSaveDraft();
  });

  el('folderInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => {
      const n = f.name;
      return !n.startsWith('.') && n !== 'Thumbs.db' && n !== 'desktop.ini';
    });
    if (files.length === 0) return;

    const relPath = files[0].webkitRelativePath || '';
    const folderName = relPath.split('/')[0] || '已選取資料夾';
    el('folderStatus').textContent = `正在解析「${folderName}」與壓縮照片...`;

    const xlsFile = files.find((f) => /\.(xls|xlsx)$/i.test(f.name) && !f.name.startsWith('~$'));
    const txtFile = files.find((f) => /\.txt$/i.test(f.name));
    const imageFiles = files.filter((f) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name)).sort(naturalSort).slice(0, MAX_FOLDER_IMAGES);

    let parsed = null;
    if (xlsFile) {
      try {
        const res = await XlsParser.parseExcelFile(xlsFile);
        parsed = {
          ...res,
          roadAddress: res.location,
          location: res.adminCity || XlsParser.extractFirstLevelAdmin(res.location)
        };
      } catch (err) {
        console.warn('Excel 解析失敗，改用備援：', err);
      }
    }
    if (!parsed && txtFile) {
      parsed = parseTextFileContent(await txtFile.text());
    }
    if (!parsed) {
      parsed = parseFolderNameFallback(folderName);
    }

    await MediaStore.deleteImagesByOwner('__current__').catch(() => {});
    clearDraftThumbCache();

    const images = [];
    for (let i = 0; i < imageFiles.length; i++) {
      const imgF = imageFiles[i];
      el('folderStatus').textContent = `正在處理照片（${i + 1} / ${imageFiles.length}）...`;
      try {
        const { ref, thumbDataUrl } = await compressImageToRecord(imgF, '__current__');
        images.push(ref);
        draftThumbCache.set(ref.id, thumbDataUrl);
      } catch (err) {
        console.warn(err);
      }
    }

    currentDraft = {
      id: 'draft_' + Date.now(),
      folderName,
      parsed,
      images,
      appendCard: el('chkAppendCard').checked,
      mpMode: document.querySelector('input[name="mpMode"]:checked')?.value || 'sale',
      fullTextOverride: null
    };

    el('folderStatus').textContent = `已載入「${folderName}」（${images.length} 張照片）`;
    syncDraftToUI();
    scheduleSaveDraft();
  });

  // --- 物件庫管理 (A2 + 持久化) ---
  function renderPropertyLibrary() {
    const listEl = el('propertyLibraryList');
    el('libraryCountBadge').textContent = `${propertyLibrary.length} 間`;
    listEl.innerHTML = '';

    if (propertyLibrary.length === 0) {
      listEl.innerHTML = '<div class="hint-text" style="margin-top:0;">尚未儲存任何物件。載入資料夾後按「存進物件庫」，即可一次排程多間物件交錯輪播。</div>';
      return;
    }

    propertyLibrary.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'lib-item';
      const priceLabel = item.parsed?.priceWan ? `${Number(item.parsed.priceWan).toLocaleString()} 萬` : '';
      row.innerHTML = `
        <div class="lib-item-info">
          <div class="lib-item-title">${item.parsed?.title || '未命名物件'}</div>
          <div class="lib-item-sub">${priceLabel} | ${item.parsed?.roadAddress || item.parsed?.location || ''} | ${(item.images || []).length} 張照</div>
        </div>
        <div class="lib-item-actions">
          <button type="button" class="mini-pill lib-load-btn">載入</button>
          <button type="button" class="icon-btn lib-del-btn" title="刪除物件">${SVG_TRASH}</button>
        </div>
      `;

      row.querySelector('.lib-load-btn').addEventListener('click', async () => {
        await MediaStore.deleteImagesByOwner('__current__').catch(() => {});
        clearDraftThumbCache();

        const libIds = (item.images || []).map((x) => x?.id).filter(Boolean);
        let clonedRefs = [];
        if (libIds.length > 0) {
          clonedRefs = await MediaStore.cloneImagesToOwner(libIds, '__current__');
        } else if ((item.images || []).some((x) => x && x.dataUrl)) {
          clonedRefs = await MediaStore.migrateLegacyImages(item.images, '__current__');
        }

        currentDraft = {
          ...JSON.parse(JSON.stringify(item)),
          images: clonedRefs
        };
        await hydrateDraftThumbs(currentDraft.images);
        el('folderStatus').textContent = `已從物件庫載入「${currentDraft.parsed?.title || '物件'}」`;
        syncDraftToUI();
        scheduleSaveDraft();
      });

      row.querySelector('.lib-del-btn').addEventListener('click', async () => {
        if (!confirm(`確定要從物件庫移除「${item.parsed?.title || '此物件'}」嗎？`)) return;
        await MediaStore.deleteImagesByOwner(item.id).catch(() => {});
        propertyLibrary = propertyLibrary.filter((p) => p.id !== item.id);
        selectedRotationPropIds.delete(item.id);
        await chrome.storage.local.set({
          propertyLibrary,
          selectedRotationPropIds: Array.from(selectedRotationPropIds)
        });
        renderPropertyLibrary();
        renderRotationPropertyList();
      });

      listEl.appendChild(row);
    });
  }

  el('btnSaveToLibrary').addEventListener('click', async () => {
    const payload = buildPayloadFromUI();
    if (!payload.parsed.title) {
      alert('請先填入案名 / 標題再存進物件庫！');
      return;
    }
    const existingIdx = propertyLibrary.findIndex((p) => p.parsed?.title === payload.parsed.title);
    const entryId = existingIdx >= 0 ? propertyLibrary[existingIdx].id : 'lib_' + Date.now();

    if (existingIdx >= 0) {
      await MediaStore.deleteImagesByOwner(entryId).catch(() => {});
    }

    const curIds = (currentDraft.images || []).map((x) => x?.id).filter(Boolean);
    let clonedRefs = [];
    if (curIds.length > 0) {
      clonedRefs = await MediaStore.cloneImagesToOwner(curIds, entryId);
    } else if ((currentDraft.images || []).some((x) => x && x.dataUrl)) {
      clonedRefs = await MediaStore.migrateLegacyImages(currentDraft.images, entryId);
    }

    const entry = {
      id: entryId,
      folderName: currentDraft.folderName,
      parsed: payload.parsed,
      fullTextOverride: payload.fullText,
      appendCard: el('chkAppendCard').checked,
      mpMode: payload.mode,
      images: clonedRefs,
      savedAt: Date.now()
    };

    if (existingIdx >= 0) {
      propertyLibrary[existingIdx] = entry;
    } else {
      propertyLibrary.unshift(entry);
    }

    selectedRotationPropIds.add(entry.id);
    await chrome.storage.local.set({
      propertyLibrary,
      selectedRotationPropIds: Array.from(selectedRotationPropIds)
    });
    renderPropertyLibrary();
    renderRotationPropertyList();
    showUploadLog(`已將「${payload.parsed.title}」存進物件庫，可至「輪播」分頁進行多物件交錯排程。`);
  });

  // --- Tab 1 執行單次填表 ---
  async function getActiveFbTabOrCreate(targetUrl) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (targetUrl) {
      if (tab && tab.id) {
        await chrome.tabs.update(tab.id, { url: targetUrl });
        await waitForTabLoad(tab.id);
        return tab.id;
      }
      const created = await chrome.tabs.create({ url: targetUrl });
      await waitForTabLoad(created.id);
      return created.id;
    }
    return tab?.id;
  }

  function waitForTabLoad(tabId) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }, 18000);
      function listener(id, info) {
        if (id === tabId && info.status === 'complete') {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          setTimeout(resolve, 1400);
        }
      }
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  async function ensureContentReady(tabId) {
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'PING' });
    } catch {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['selectors.js', 'content.js'] });
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  el('btnFillMarketplace').addEventListener('click', async () => {
    const payload = buildPayloadFromUI();
    const limit = payload.mode === 'sale' ? MP_SALE_PHOTO_LIMIT : undefined;
    const imageIds = (payload.images || []).map((x) => x?.id).filter(Boolean);
    const targetUrl = payload.mode === 'rental'
      ? 'https://www.facebook.com/marketplace/create/rental'
      : 'https://www.facebook.com/marketplace/create/item';

    showUploadLog('正在自動跳轉到 Marketplace 並分批傳送照片與欄位...');
    const tabId = await getActiveFbTabOrCreate(targetUrl);
    await ensureContentReady(tabId);

    let stagedToken = null;
    if (imageIds.length > 0) {
      const staged = await MediaStore.stageImagesToTab(tabId, imageIds, { limit });
      stagedToken = staged.token;
    } else if (limit && payload.images.length > limit) {
      payload.images = payload.images.slice(0, limit);
    }

    const sendPayload = {
      ...payload,
      stagedImageToken: stagedToken,
      images: imageIds.length > 0 ? [] : payload.images
    };

    const res = await chrome.tabs.sendMessage(tabId, { action: 'FILL_MARKETPLACE', payload: sendPayload });
    if (res?.ok) {
      showUploadLog(`已填入：${(res.filled || []).join('、')} ＋ ${res.imgCount || 0} 張照片。請在臉書畫面確認後勾選同步社團並按「發佈」。`);
    } else {
      showUploadLog(`填入失敗：${res?.error || '請確認已登入 Facebook'}`, true);
    }
  });

  el('btnFillCurrentGroup').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.includes('facebook.com/groups/')) {
      showUploadLog('請先在左側瀏覽器打開任一個 Facebook 社團頁面！', true);
      return;
    }
    const payload = buildPayloadFromUI();
    payload.antiDupImage = rotationSettings.antiDupImage;
    payload.autoSubmit = false;
    payload.watchManual = false;

    const imageIds = (payload.images || []).map((x) => x?.id).filter(Boolean);
    showUploadLog('正在填入目前開啟的 FB 社團貼文...');
    await ensureContentReady(tab.id);

    let stagedToken = null;
    if (imageIds.length > 0) {
      const staged = await MediaStore.stageImagesToTab(tab.id, imageIds);
      stagedToken = staged.token;
    }

    const sendPayload = {
      ...payload,
      stagedImageToken: stagedToken,
      images: imageIds.length > 0 ? [] : payload.images
    };

    const res = await chrome.tabs.sendMessage(tab.id, { action: 'FILL_GROUP_POST', payload: sendPayload });
    if (res?.ok) {
      if (res.buySellListing) {
        showUploadLog(`商品拍賣表單填入完成（${(res.filled || []).join('、')}＋${res.imgCount ?? 0} 張照片），請確認後按「繼續」→「發佈」。`);
      } else {
        showUploadLog(`社團圖文填入完成（${res.imgCount ?? 0} 張照片），請確認後按下「發佈」。`);
      }
      chrome.runtime.sendMessage({
        type: 'RECORD_PUBLISHED_ITEM',
        record: {
          platform: 'group',
          title: payload.parsed?.title,
          priceWan: payload.parsed?.priceWan,
          roadAddress: payload.parsed?.roadAddress || payload.parsed?.location || '',
          groupName: res.groupName || 'FB 社團',
          url: res.postUrl || tab.url.split('?')[0],
          postStatus: res.postStatus || 'active',
          urlUncertain: Boolean(res.urlUncertain)
        }
      }).catch(() => {});
    } else {
      showUploadLog(`填入失敗：${res?.error || '未知錯誤'}`, true);
    }
  });

  // --- Tab 2: 輪播物件選取 & 社團清單 (B1 + 完整儲存) ---
  async function clearCurrentDraftFromRotation() {
    if (!confirm('確定要清除目前編輯中的草稿（含照片與欄位）嗎？不會影響已存進物件庫的物件。')) return;
    await MediaStore.deleteImagesByOwner('__current__').catch(() => {});
    clearDraftThumbCache();
    currentDraft = {
      id: 'draft_current',
      folderName: '',
      parsed: {
        title: '',
        price: '',
        priceWan: '',
        area: '',
        bedrooms: '',
        bathrooms: '',
        location: '',
        roadAddress: '',
        body: ''
      },
      images: [],
      appendCard: true,
      mpMode: currentDraft.mpMode || 'sale',
      fullTextOverride: null
    };
    selectedRotationPropIds.delete('__current__');
    await chrome.storage.local.set({
      activeDraft: currentDraft,
      selectedRotationPropIds: Array.from(selectedRotationPropIds)
    });
    el('folderStatus').textContent = '支援 Case Study (.xls/.xlsx)、.txt 文案與物件照片（自動記憶草稿）';
    syncDraftToUI();
  }

  function renderRotationPropertyList() {
    const container = el('rotPropertyList');
    if (!container) return;
    container.innerHTML = '';

    const candidates = [];
    if (currentDraft.parsed?.title || currentDraft.fullTextOverride) {
      const p = buildPayloadFromUI();
      candidates.push({
        id: '__current__',
        parsed: p.parsed,
        fullText: p.fullText,
        images: p.images,
        labelPrefix: '【目前編輯】'
      });
    }
    propertyLibrary.forEach((item) => {
      const fullText = item.fullTextOverride || composeFullText(item.parsed?.body, item.appendCard !== false);
      candidates.push({
        id: item.id,
        parsed: item.parsed,
        fullText,
        images: item.images || [],
        labelPrefix: ''
      });
    });

    if (candidates.length === 0) {
      container.innerHTML = '<div class="hint-text" style="margin-top:0;">請先到「上架」分頁選擇物件資料夾或存進物件庫。</div>';
      el('rotPropSelectedCount').textContent = '0 間';
      return;
    }

    let selectedCount = 0;
    candidates.forEach((item) => {
      const isChecked = selectedRotationPropIds.has(item.id);
      if (isChecked) selectedCount++;
      const row = document.createElement('div');
      row.className = 'group-item';
      const delTitle = item.id === '__current__' ? '清除目前草稿' : '從物件庫刪除此物件';
      row.innerHTML = `
        <label>
          <input type="checkbox" ${isChecked ? 'checked' : ''} />
          <span class="group-name-txt">${item.labelPrefix}${item.parsed?.title || '未命名物件'}</span>
        </label>
        <div class="group-meta-right">
          <span class="prop-count-chip mono">${(item.images || []).length} 張</span>
          <button type="button" class="icon-btn rot-prop-del-btn" title="${delTitle}">${SVG_TRASH}</button>
        </div>
      `;
      row.querySelector('input').addEventListener('change', async (e) => {
        if (e.target.checked) selectedRotationPropIds.add(item.id);
        else selectedRotationPropIds.delete(item.id);
        await chrome.storage.local.set({ selectedRotationPropIds: Array.from(selectedRotationPropIds) });
        renderRotationPropertyList();
      });

      row.querySelector('.rot-prop-del-btn').addEventListener('click', async () => {
        if (item.id === '__current__') {
          await clearCurrentDraftFromRotation();
          return;
        }
        if (!confirm(`確定要從物件庫永久刪除「${item.parsed?.title || '此物件'}」嗎？`)) return;
        await MediaStore.deleteImagesByOwner(item.id).catch(() => {});
        propertyLibrary = propertyLibrary.filter((p) => p.id !== item.id);
        selectedRotationPropIds.delete(item.id);
        await chrome.storage.local.set({
          propertyLibrary,
          selectedRotationPropIds: Array.from(selectedRotationPropIds)
        });
        renderPropertyLibrary();
        renderRotationPropertyList();
      });

      container.appendChild(row);
    });
    el('rotPropSelectedCount').textContent = `${selectedCount} 間`;
    updateRotationEstimateAndWarnings();
  }

  function getFilteredGroups() {
    const kw = (el('groupSearchInput')?.value || '').trim().toLowerCase();
    if (!kw) return savedGroups;
    return savedGroups.filter((g) =>
      (g.name || '').toLowerCase().includes(kw) || (g.tag || '').toLowerCase().includes(kw)
    );
  }

  function renderGroupList() {
    const listEl = el('groupList');
    if (!listEl) return;
    listEl.innerHTML = '';

    const totalChecked = savedGroups.filter((g) => g.checked).length;
    el('groupSelectedCount').textContent = `${totalChecked} / ${savedGroups.length} 個`;

    const visible = getFilteredGroups();
    if (visible.length === 0) {
      listEl.innerHTML = `<div class="hint-text" style="margin-top:0;">${savedGroups.length === 0 ? '尚未建立社團清單，可點擊上方「一鍵掃描我已加入的 FB 社團」。' : '找不到符合關鍵字的社團。'}</div>`;
      return;
    }

    const nowMs = Date.now();
    const issueMap = new Map(
      (groupIssuesLog || []).map((iss) => [RotationCore.normalizeGroupUrl(iss.groupUrl || iss.normalizedUrl || ''), iss])
    );
    visible.forEach((g) => {
      const check = RotationCore.canPostToGroup(g.url, groupPostLog, rotationSettings, nowMs);
      const issue = issueMap.get(RotationCore.normalizeGroupUrl(g.url));
      const item = document.createElement('div');
      item.className = 'group-item';
      item.innerHTML = `
        <label title="${g.url}">
          <input type="checkbox" ${g.checked ? 'checked' : ''} />
          <span class="group-name-txt"></span>
        </label>
        <div class="group-meta-right">
          ${issue ? `<span class="group-issue-tag" title="${(issue.reasonLabel || '異常')}：${(issue.detail || '').replace(/"/g, '&quot;')}">略過</span>` : ''}
          ${!check.allowed ? `<span class="group-cd-tag" title="${check.reason}">冷卻中</span>` : ''}
          <button type="button" class="group-tag" title="點擊編輯分組標籤"></button>
          <button type="button" class="icon-btn del-btn" title="刪除社團">${SVG_TRASH}</button>
        </div>
      `;
      item.querySelector('.group-name-txt').textContent = g.name;
      item.querySelector('.group-tag').textContent = g.tag || '+標籤';

      item.querySelector('input').addEventListener('change', async (e) => {
        g.checked = e.target.checked;
        await chrome.storage.local.set({ savedGroups });
        el('groupSelectedCount').textContent = `${savedGroups.filter((x) => x.checked).length} / ${savedGroups.length} 個`;
        renderGroupIssues();
      });

      item.querySelector('.group-tag').addEventListener('click', async () => {
        const tag = prompt(`為「${g.name}」設定分組標籤（例如：桃園南崁、高雄北區）：`, g.tag || '');
        if (tag === null) return;
        g.tag = tag.trim();
        await chrome.storage.local.set({ savedGroups });
        renderGroupList();
      });

      item.querySelector('.del-btn').addEventListener('click', async () => {
        savedGroups = savedGroups.filter((x) => x.url !== g.url);
        await chrome.storage.local.set({ savedGroups });
        renderGroupList();
      });

      listEl.appendChild(item);
    });
    updateRotationEstimateAndWarnings();
  }

  function renderGroupIssues() {
    const card = el('groupIssuesCard');
    const listEl = el('groupIssuesList');
    const countEl = el('groupIssuesCount');
    if (!card || !listEl || !countEl) return;

    const issues = Array.isArray(groupIssuesLog) ? groupIssuesLog : [];
    if (issues.length === 0) {
      card.classList.add('hidden');
      listEl.innerHTML = '';
      countEl.textContent = '0 個';
      return;
    }

    card.classList.remove('hidden');
    countEl.textContent = `${issues.length} 個`;
    listEl.innerHTML = '';

    const groupByNorm = new Map(
      savedGroups.map((g) => [RotationCore.normalizeGroupUrl(g.url), g])
    );

    issues.forEach((iss) => {
      const norm = RotationCore.normalizeGroupUrl(iss.groupUrl || iss.normalizedUrl || '');
      const matchedGroup = groupByNorm.get(norm);
      const isCheckedInList = Boolean(matchedGroup && matchedGroup.checked);

      const row = document.createElement('div');
      row.className = 'issue-item';

      const head = document.createElement('div');
      head.className = 'issue-head';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'issue-name';
      nameSpan.textContent = iss.groupName || 'FB 社團';
      nameSpan.title = iss.groupName || iss.groupUrl || '';
      const reasonSpan = document.createElement('span');
      reasonSpan.className = 'issue-reason-tag';
      reasonSpan.textContent = iss.reasonLabel || '無法發文';
      head.appendChild(nameSpan);
      head.appendChild(reasonSpan);

      const detailEl = document.createElement('div');
      detailEl.className = 'issue-detail';
      detailEl.textContent = iss.detail || '輪播時無法發文，已自動略過。';

      const footer = document.createElement('div');
      footer.className = 'issue-footer';
      const metaEl = document.createElement('span');
      metaEl.className = 'issue-meta mono';
      metaEl.textContent = `${iss.lastSeenStr || ''} · ${iss.count || 1} 次`;

      const actions = document.createElement('div');
      actions.className = 'issue-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'issue-btn';
      openBtn.textContent = '前往社團';
      openBtn.addEventListener('click', () => {
        if (iss.groupUrl) chrome.tabs.create({ url: iss.groupUrl });
      });

      const uncheckBtn = document.createElement('button');
      uncheckBtn.type = 'button';
      uncheckBtn.className = 'issue-btn';
      uncheckBtn.textContent = matchedGroup ? (isCheckedInList ? '取消勾選' : '已取消勾選') : '不在清單';
      uncheckBtn.disabled = !isCheckedInList;
      uncheckBtn.addEventListener('click', async () => {
        if (!matchedGroup) return;
        matchedGroup.checked = false;
        await chrome.storage.local.set({ savedGroups });
        renderGroupList();
        renderGroupIssues();
      });

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'icon-btn';
      dismissBtn.title = '移除此紀錄';
      dismissBtn.innerHTML = SVG_CLOSE;
      dismissBtn.addEventListener('click', async () => {
        groupIssuesLog = groupIssuesLog.filter((x) => x.id !== iss.id);
        await chrome.storage.local.set({ groupIssuesLog });
        renderGroupIssues();
        renderGroupList();
      });

      actions.appendChild(openBtn);
      actions.appendChild(uncheckBtn);
      actions.appendChild(dismissBtn);
      footer.appendChild(metaEl);
      footer.appendChild(actions);

      row.appendChild(head);
      row.appendChild(detailEl);
      row.appendChild(footer);
      listEl.appendChild(row);
    });
  }

  el('btnUncheckAllIssueGroups')?.addEventListener('click', async () => {
    const issueUrls = new Set(
      (groupIssuesLog || []).map((iss) => RotationCore.normalizeGroupUrl(iss.groupUrl || iss.normalizedUrl || ''))
    );
    let changed = 0;
    savedGroups.forEach((g) => {
      if (g.checked && issueUrls.has(RotationCore.normalizeGroupUrl(g.url))) {
        g.checked = false;
        changed += 1;
      }
    });
    if (changed > 0) {
      await chrome.storage.local.set({ savedGroups });
      renderGroupList();
      renderGroupIssues();
      alert(`已取消勾選 ${changed} 個異常／不可發文社團！`);
    } else {
      alert('異常清單中的社團皆已取消勾選。');
    }
  });

  el('btnClearGroupIssues')?.addEventListener('click', async () => {
    if (!groupIssuesLog.length) return;
    if (!confirm('確定要清空所有略過／異常社團紀錄嗎？')) return;
    groupIssuesLog = [];
    await chrome.storage.local.set({ groupIssuesLog: [] });
    renderGroupIssues();
    renderGroupList();
  });

  el('groupSearchInput').addEventListener('input', renderGroupList);

  el('btnSelectVisibleGroups').addEventListener('click', async () => {
    getFilteredGroups().forEach((g) => { g.checked = true; });
    await chrome.storage.local.set({ savedGroups });
    renderGroupList();
  });

  el('btnClearVisibleGroups').addEventListener('click', async () => {
    getFilteredGroups().forEach((g) => { g.checked = false; });
    await chrome.storage.local.set({ savedGroups });
    renderGroupList();
  });

  el('btnExportGroups').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(savedGroups, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fb-groups-list-${RotationCore.getDayKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el('importGroupsInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const arr = JSON.parse(await file.text());
      if (!Array.isArray(arr)) throw new Error('JSON 格式錯誤');
      const map = new Map(savedGroups.map((g) => [RotationCore.normalizeGroupUrl(g.url), g]));
      let added = 0;
      arr.forEach((g) => {
        if (!g?.url) return;
        const norm = RotationCore.normalizeGroupUrl(g.url);
        if (!map.has(norm)) {
          map.set(norm, { name: g.name || 'FB 社團', url: norm, checked: false, tag: g.tag || '' });
          added++;
        }
      });
      savedGroups = Array.from(map.values());
      await chrome.storage.local.set({ savedGroups });
      renderGroupList();
      alert(`匯入完成！新增 ${added} 個社團（總共 ${savedGroups.length} 個）。`);
    } catch (err) {
      alert(`匯入失敗：${err.message}`);
    }
    e.target.value = '';
  });

  el('btnScanJoinedGroups').addEventListener('click', async () => {
    const btn = el('btnScanJoinedGroups');
    const st = el('scanGroupStatus');
    btn.disabled = true;
    st.classList.remove('hidden', 'error-text');
    st.classList.add('success-text');
    st.textContent = '正在自動開啟您的 FB「已加入社團」頁面並捲動掃描，請稍候約 10～20 秒...';

    try {
      const res = await chrome.runtime.sendMessage({ action: 'START_SCAN_GROUPS' });
      if (res?.ok) {
        const data = await chrome.storage.local.get(['savedGroups']);
        savedGroups = data.savedGroups || [];
        renderGroupList();
        st.textContent = `掃描完成！畫面共掃到 ${res.scannedCount} 個，本次新加入 ${res.addedCount} 個（清單共 ${res.total} 個，請在下方勾選要發的社團，勾選會自動儲存）。`;
      } else {
        st.classList.remove('success-text');
        st.classList.add('error-text');
        st.textContent = `掃描失敗：${res?.error || '請確認已登入 Facebook'}`;
      }
    } catch (err) {
      st.classList.remove('success-text');
      st.classList.add('error-text');
      st.textContent = `掃描發生錯誤：${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  el('btnAddGroup').addEventListener('click', async () => {
    const name = el('newGroupName').value.trim();
    const rawUrl = el('newGroupUrl').value.trim();
    if (!name || !rawUrl.includes('facebook.com/groups/')) {
      alert('請輸入正確的社團名稱與 https://www.facebook.com/groups/... 網址');
      return;
    }
    const url = RotationCore.normalizeGroupUrl(rawUrl);
    if (!savedGroups.some((g) => RotationCore.normalizeGroupUrl(g.url) === url)) {
      savedGroups.push({ name, url, checked: true, tag: '' });
      await chrome.storage.local.set({ savedGroups });
    }
    el('newGroupName').value = '';
    el('newGroupUrl').value = '';
    renderGroupList();
  });

  el('btnGrabCurrentUrl').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.includes('facebook.com/groups/')) {
      alert('目前分頁不是 Facebook 社團頁面！');
      return;
    }
    el('newGroupUrl').value = RotationCore.normalizeGroupUrl(tab.url);
    el('newGroupName').value = (tab.title || '').replace(/\s*\|\s*Facebook.*$/i, '').trim() || 'FB 社團';
  });

  // --- 風控設定雙向綁定＋即時儲存 ---
  function applySettingsToUI(opts) {
    const distRadio = document.querySelector(`input[name="distributionMode"][value="${opts.distributionMode || 'single_round'}"]`);
    if (distRadio) distRadio.checked = true;

    const presetRadio = document.querySelector(`input[name="safetyPreset"][value="${opts.preset}"]`);
    if (presetRadio) presetRadio.checked = true;
    el('customDelayRow').classList.toggle('hidden', opts.preset !== 'custom');

    el('minDelayMin').value = opts.minDelayMin;
    el('maxDelayMin').value = opts.maxDelayMin;
    el('dailyLimit').value = opts.dailyLimit;
    el('perGroupDailyLimit').value = opts.perGroupDailyLimit;
    el('perGroupCooldownHours').value = opts.perGroupCooldownHours;
    el('activeStartHour').value = opts.activeStartHour;
    el('activeEndHour').value = opts.activeEndHour;
    el('autoDeleteDays').value = opts.autoDeleteDays;
    el('chkAutoDeleteEnabled').checked = opts.autoDeleteEnabled;
    el('chkAutoRepostOnExpire').checked = opts.autoRepostOnExpire;
    el('autoBumpDays').value = opts.autoBumpDays;
    el('chkSpinText').checked = opts.spinText;
    el('chkRotateCover').checked = opts.rotateCover;
    el('chkAntiDupImage').checked = opts.antiDupImage;
    el('chkAutoSubmit').checked = opts.autoSubmit;
    if (el('chkUseAiSpin')) el('chkUseAiSpin').checked = Boolean(opts.useAiSpin);
    updateDailyStatsBadge();
    updateRotationEstimateAndWarnings();
  }

  function readSettingsFromUI() {
    const distributionMode = document.querySelector('input[name="distributionMode"]:checked')?.value || 'single_round';
    const preset = document.querySelector('input[name="safetyPreset"]:checked')?.value || 'steady';
    return RotationCore.sanitizeOptions({
      ...rotationSettings,
      distributionMode,
      preset,
      minDelayMin: el('minDelayMin').value,
      maxDelayMin: el('maxDelayMin').value,
      dailyLimit: el('dailyLimit').value,
      perGroupDailyLimit: el('perGroupDailyLimit').value,
      perGroupCooldownHours: el('perGroupCooldownHours').value,
      activeStartHour: el('activeStartHour').value,
      activeEndHour: el('activeEndHour').value,
      autoDeleteDays: el('autoDeleteDays').value,
      autoDeleteEnabled: el('chkAutoDeleteEnabled').checked,
      autoRepostOnExpire: el('chkAutoRepostOnExpire').checked,
      autoBumpDays: el('autoBumpDays').value,
      spinText: el('chkSpinText').checked,
      rotateCover: el('chkRotateCover').checked,
      antiDupImage: el('chkAntiDupImage').checked,
      autoSubmit: el('chkAutoSubmit').checked,
      useAiSpin: el('chkUseAiSpin')?.checked || false
    });
  }

  async function saveRotationSettingsFromUI() {
    rotationSettings = readSettingsFromUI();
    applySettingsToUI(rotationSettings);
    await chrome.storage.local.set({ rotationSettings });
  }

  document.querySelectorAll('input[name="distributionMode"]').forEach((r) => {
    r.addEventListener('change', saveRotationSettingsFromUI);
  });

  document.querySelectorAll('input[name="safetyPreset"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (r.value === 'steady') {
        el('minDelayMin').value = 25;
        el('maxDelayMin').value = 45;
      } else if (r.value === 'quick') {
        el('minDelayMin').value = 3;
        el('maxDelayMin').value = 6;
      }
      saveRotationSettingsFromUI();
    });
  });

  [
    'minDelayMin', 'maxDelayMin', 'dailyLimit', 'perGroupDailyLimit',
    'perGroupCooldownHours', 'activeStartHour', 'activeEndHour', 'autoDeleteDays',
    'chkAutoDeleteEnabled', 'chkAutoRepostOnExpire', 'autoBumpDays',
    'chkSpinText', 'chkRotateCover', 'chkAntiDupImage', 'chkAutoSubmit', 'chkUseAiSpin'
  ].forEach((id) => {
    el(id)?.addEventListener('change', saveRotationSettingsFromUI);
  });

  function updateDailyStatsBadge() {
    const todayKey = RotationCore.getDayKey();
    const cnt = dailyStats?.dayKey === todayKey ? (Number(dailyStats.count) || 0) : 0;
    el('dailyStatsBadge').textContent = `今日已發 ${cnt} / ${rotationSettings.dailyLimit}`;
  }

  function updateRotationEstimateAndWarnings() {
    const estEl = el('rotationPlanEstimate');
    if (estEl) {
      let propCount = 0;
      if (selectedRotationPropIds.has('__current__') && (currentDraft.parsed?.title || currentDraft.fullTextOverride)) {
        propCount++;
      }
      propertyLibrary.forEach((item) => {
        if (selectedRotationPropIds.has(item.id)) propCount++;
      });
      const groupCount = savedGroups.filter((g) => g.checked).length;

      if (propCount > 0 && groupCount > 0) {
        const isMatrix = rotationSettings.distributionMode === 'full_matrix';
        const totalPosts = isMatrix ? propCount * groupCount : groupCount;
        const estDays = Math.max(1, Math.ceil(totalPosts / Math.max(1, rotationSettings.dailyLimit)));
        estEl.classList.remove('hidden');
        estEl.innerHTML = isMatrix
          ? `<span class="mono">試算：${propCount} 案 × ${groupCount} 社團 ＝ 共 ${totalPosts} 篇</span>（依每日上限約需 <span class="mono">${estDays}</span> 天自動跨日發完）`
          : `<span class="mono">單輪交錯：${propCount} 案分攤 ${groupCount} 社團 ＝ 共 ${totalPosts} 篇</span>（約需 <span class="mono">${estDays}</span> 天完成）`;
      } else {
        estEl.classList.add('hidden');
      }
    }

    const warnBox = el('riskWarningBanner');
    if (warnBox && typeof RotationCore.evaluateRiskWarnings === 'function') {
      const warnings = RotationCore.evaluateRiskWarnings(rotationSettings);
      if (warnings.length > 0) {
        warnBox.classList.remove('hidden');
        warnBox.innerHTML = `<strong>帳號風險提醒（資深老帳可自行斟酌）：</strong><ul>${warnings.map((w) => `<li>${w}</li>`).join('')}</ul>`;
      } else {
        warnBox.classList.add('hidden');
        warnBox.innerHTML = '';
      }
    }
  }

  // --- 輪播儀表板狀態渲染 ---
  function renderRotationState(state) {
    latestRotationState = state;
    const logBox = el('queueLog');
    const summaryEl = el('rotationSummaryText');
    const cdEl = el('rotationCountdownText');
    const btnStart = el('btnStartQueue');
    const btnPause = el('btnPauseQueue');
    const btnStop = el('btnStopQueue');
    const btnManual = el('btnManualNext');

    if (!state || state.status === 'idle') {
      summaryEl.textContent = '尚未啟動輪播排程。可勾選多間物件＋多個社團後點擊下方開始。';
      cdEl.classList.add('hidden');
      btnStart.disabled = false;
      btnPause.disabled = true;
      btnStop.disabled = true;
      btnManual.classList.add('hidden');
      return;
    }

    const activeStatuses = ['running_step', 'waiting_alarm', 'waiting_active_hours', 'waiting_next_day', 'waiting_cooldown', 'paused', 'waiting_manual'];
    const isActive = activeStatuses.includes(state.status);
    btnStart.disabled = isActive;
    btnPause.disabled = !isActive;
    btnStop.disabled = !isActive;
    btnPause.textContent = state.status === 'paused' ? '繼續排程' : '暫停排程';
    btnManual.classList.toggle('hidden', state.status !== 'waiting_manual');

    summaryEl.textContent = `進度：第 ${Math.min((state.currentIndex || 0) + (isActive ? 1 : 0), state.total || 0)} / ${state.total || 0} 筆`;
    logBox.classList.remove('hidden', 'is-anomaly');
    if (state.status === 'blocked_anomaly') logBox.classList.add('is-anomaly');
    logBox.textContent = state.lastMessage || '';

    if (countdownInterval) clearInterval(countdownInterval);
    if (state.nextRunAt && ['waiting_alarm', 'waiting_active_hours', 'waiting_next_day', 'waiting_cooldown'].includes(state.status)) {
      cdEl.classList.remove('hidden');
      const tick = () => {
        const diffSec = Math.max(0, Math.round((state.nextRunAt - Date.now()) / 1000));
        const hrs = Math.floor(diffSec / 3600);
        const min = Math.floor((diffSec % 3600) / 60);
        const sec = diffSec % 60;
        const timeText = hrs > 0
          ? `${hrs} 小時 ${String(min).padStart(2, '0')} 分 ${String(sec).padStart(2, '0')} 秒`
          : `${min} 分 ${String(sec).padStart(2, '0')} 秒`;
        const msg = diffSec === 0
          ? '即將觸發下一篇發文...'
          : `距離下次發文 ${timeText}（可關閉側邊欄去忙別的事）`;
        cdEl.innerHTML = `${SVG_CLOCK}<span class="mono">${msg}</span>`;
      };
      tick();
      countdownInterval = setInterval(tick, 1000);
    } else {
      cdEl.classList.add('hidden');
    }
  }

  el('btnStartQueue').addEventListener('click', async () => {
    const toImageRefs = (imgs) => (imgs || []).map((x) => ({
      id: x?.id || '',
      name: x?.name || 'image.jpg',
      type: x?.type || 'image/jpeg'
    })).filter((x) => x.id);

    const selectedProps = [];
    if (selectedRotationPropIds.has('__current__') && (currentDraft.parsed?.title || currentDraft.fullTextOverride)) {
      const p = buildPayloadFromUI();
      selectedProps.push({
        id: '__current__',
        parsed: p.parsed,
        fullText: p.fullText,
        imageRefs: toImageRefs(p.images)
      });
    }
    propertyLibrary.forEach((item) => {
      if (selectedRotationPropIds.has(item.id)) {
        const fullText = item.fullTextOverride || composeFullText(item.parsed?.body, item.appendCard !== false);
        selectedProps.push({
          id: item.id,
          parsed: item.parsed,
          fullText,
          imageRefs: toImageRefs(item.images)
        });
      }
    });

    if (selectedProps.length === 0) {
      alert('請至少勾選 1 間要輪播的物件！');
      return;
    }

    const selectedGroups = savedGroups.filter((g) => g.checked);
    if (selectedGroups.length === 0) {
      alert('請至少勾選 1 個要發文的 FB 社團！');
      return;
    }

    await saveRotationSettingsFromUI();

    if (rotationSettings.preset === 'quick' && selectedGroups.length > 5) {
      const ok = confirm(`您選擇了「輕量快速模式」，但勾選了 ${selectedGroups.length} 個社團。為保護帳號安全，建議改用「穩健全日模式」或減少至 5 個以內。確定仍要繼續嗎？`);
      if (!ok) return;
    }

    const warnings = typeof RotationCore.evaluateRiskWarnings === 'function'
      ? RotationCore.evaluateRiskWarnings(rotationSettings)
      : [];
    if (warnings.length > 0) {
      const ok = confirm(`目前的風控設定有以下提醒：\n\n• ${warnings.join('\n• ')}\n\n確定仍要啟動輪播排程嗎？`);
      if (!ok) return;
    }

    const res = await chrome.runtime.sendMessage({
      action: 'START_ROTATION',
      properties: selectedProps,
      groups: selectedGroups,
      options: rotationSettings
    });
    if (!res?.ok) {
      alert(`無法啟動輪播：${res?.error || '未知錯誤'}`);
    } else {
      renderRotationState(res.state);
    }
  });

  el('btnPauseQueue').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'PAUSE_ROTATION' }));
  el('btnStopQueue').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'STOP_ROTATION' }));
  el('btnManualNext').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'CONFIRM_MANUAL_NEXT' }));

  // --- Tab 3: 發佈紀錄與售後批量維護 ---
  function formatDaysLeft(post) {
    if (post.postStatus === 'deleted') return { text: '已刪除', cls: 'neutral' };
    if (post.postStatus === 'pending') return { text: '審核中', cls: 'pending' };
    if (!post.expiresAtTs) return { text: '曝光中', cls: '' };
    const diffDays = Math.ceil((post.expiresAtTs - Date.now()) / (24 * 3600 * 1000));
    return diffDays > 0
      ? { text: `${diffDays} 天後自動刪`, cls: '' }
      : { text: '即將自動刪', cls: 'pending' };
  }

  async function renderRecords() {
    const container = el('recordsContainer');
    if (!container) return;

    const data = await chrome.storage.local.get(['publishedProperties']);
    const list = data.publishedProperties || [];
    const kw = (el('recordSearchInput')?.value || '').trim().toLowerCase();
    const statusFilter = el('recordStatusFilter')?.value || 'all';

    const filtered = list.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (kw) {
        const hay = `${p.title || ''} ${p.roadAddress || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    container.innerHTML = '';
    if (filtered.length === 0) {
      container.innerHTML = '<div class="card"><div class="hint-text" style="margin-top:0;">目前沒有符合條件的發佈紀錄。</div></div>';
      return;
    }

    filtered.forEach((prop) => {
      const card = document.createElement('div');
      card.className = 'rec-card' + (prop.status === 'sold' ? ' is-sold' : '');

      const activeGroupPosts = (prop.posts || []).filter((p) => p.platform === 'group' && p.postStatus !== 'deleted');
      const priceLabel = prop.priceWan ? `${Number(prop.priceWan).toLocaleString()} 萬` : '未標示價格';
      const ageDays = prop.createdAtTs ? Math.max(0, Math.floor((Date.now() - prop.createdAtTs) / (24 * 3600 * 1000))) : 0;

      card.innerHTML = `
        <div class="rec-header">
          <div class="rec-title">${prop.title}</div>
          <span class="rec-status ${prop.status === 'sold' ? 'sold' : 'selling'}">
            ${prop.status === 'sold' ? '已賀成交' : `已上架 ${ageDays} 天`}
          </span>
        </div>
        <div class="rec-meta">
          目前開價 <strong class="mono">${priceLabel}</strong> ｜ ${prop.roadAddress || '未填位置'}<br/>
          最後更新 <span class="mono">${prop.updatedAt || ''}</span>（未刪社團貼文 <span class="mono">${activeGroupPosts.length}</span> 篇）
        </div>
        <div class="rec-posts-list"></div>
        <div class="rec-actions">
          <button type="button" class="rec-btn rec-btn-pipeline">${SVG_CHECK_CIRCLE}<span>賀成交下架一條龍（留言 → 刪社團文 → 開商品後台）</span></button>
          <button type="button" class="rec-btn rec-btn-price">${SVG_PRICE}<span>批量改價</span></button>
          <button type="button" class="rec-btn rec-btn-bump">${SVG_COMMENT}<span>批量留言降價</span></button>
          <button type="button" class="rec-btn rec-btn-sold">${SVG_AWARD}<span>批量賀成交</span></button>
          <button type="button" class="rec-btn rec-btn-del">${SVG_TRASH}<span>批量刪除社團文</span></button>
        </div>
        <div class="rec-footer-bar">
          <button type="button" class="rec-remove-link">移除此筆紀錄</button>
        </div>
      `;

      const postsBox = card.querySelector('.rec-posts-list');
      (prop.posts || []).forEach((post) => {
        const row = document.createElement('div');
        row.className = 'rec-post-row' + (post.postStatus === 'deleted' ? ' is-deleted' : '');
        const iconSvg = post.platform === 'marketplace' ? SVG_HOME : SVG_CHAT;
        const badgeInfo = post.platform === 'marketplace'
          ? { text: '商品後台', cls: 'neutral' }
          : formatDaysLeft(post);
        row.innerHTML = `
          <a href="${post.url}" target="_blank" title="${post.url}">${iconSvg}<span>${post.groupName}</span></a>
          <span class="rec-post-badge ${badgeInfo.cls}">${badgeInfo.text}</span>
        `;
        postsBox.appendChild(row);
      });

      card.querySelector('.rec-btn-pipeline').addEventListener('click', () => {
        const soldMsg = prompt(
          `即將啟動「${prop.title}」賀成交下架一條龍：\n1. 先在社團貼文留言賀成交（留空則略過留言直接刪文）\n2. 自動刪除 ${activeGroupPosts.length} 篇社團貼文\n3. 自動打開 Marketplace 商品後台讓您一鍵標示已售出\n\n請確認留言內容：`,
          '🎉【賀成交】本案已順利成交，感謝屋主信任與買方支持！'
        );
        if (soldMsg === null) return;
        chrome.runtime.sendMessage({
          action: 'START_MAINT_QUEUE',
          propId: prop.id,
          mode: 'sold_pipeline',
          actionPayload: { commentText: soldMsg.trim(), markSold: true }
        });
      });

      card.querySelector('.rec-btn-price').addEventListener('click', () => {
        if (activeGroupPosts.length === 0) return alert('此物件目前沒有可編輯的社團貼文紀錄！');
        const oldWan = prompt('請輸入原本的價格數字（萬），例如 1798：', prop.priceWan || '');
        if (!oldWan) return;
        const newWan = prompt('請輸入調整後的新價格數字（萬），例如 1680：');
        if (!newWan) return;
        const oldFormatted = `${Number(oldWan).toLocaleString()} 萬`;
        const newFormatted = `${Number(newWan).toLocaleString()} 萬`;
        if (!confirm(`即將依序打開 ${activeGroupPosts.length} 篇社團貼文，將內文「${oldFormatted}」改為「${newFormatted}」，確定開始嗎？`)) return;
        chrome.runtime.sendMessage({
          action: 'START_MAINT_QUEUE',
          propId: prop.id,
          mode: 'edit',
          actionPayload: { oldPrice: oldFormatted, newPrice: newFormatted, newPriceWan: newWan }
        });
      });

      card.querySelector('.rec-btn-bump').addEventListener('click', () => {
        if (activeGroupPosts.length === 0) return alert('此物件目前沒有可留言的社團貼文紀錄！');
        const newWan = prompt('請輸入最新價格（萬），例如 1680：', prop.priceWan || '');
        if (!newWan) return;
        const msg = prompt('請確認要批量留言的降價／頂文內容：', `🔥【屋主誠意調整】最新開價 ${Number(newWan).toLocaleString()} 萬！歡迎私訊或來電預約賞屋！`);
        if (!msg) return;
        chrome.runtime.sendMessage({
          action: 'START_MAINT_QUEUE',
          propId: prop.id,
          mode: 'comment',
          actionPayload: { commentText: msg, newPriceWan: newWan }
        });
      });

      card.querySelector('.rec-btn-sold').addEventListener('click', () => {
        if (activeGroupPosts.length === 0) return alert('此物件目前沒有社團貼文紀錄！');
        const msg = prompt('請確認要批量留言的賀成交內容：', '🎉【賀成交】本案已順利成交，感謝屋主信任與買方支持！歡迎委託買賣估價！');
        if (!msg) return;
        chrome.runtime.sendMessage({
          action: 'START_MAINT_QUEUE',
          propId: prop.id,
          mode: 'comment',
          actionPayload: { commentText: msg, markSold: true }
        });
      });

      card.querySelector('.rec-btn-del').addEventListener('click', () => {
        if (activeGroupPosts.length === 0) return alert('此物件已無未刪除的社團貼文！');
        if (!confirm(`確定要自動前往 ${activeGroupPosts.length} 個社團並「刪除」此物件的所有貼文嗎？`)) return;
        chrome.runtime.sendMessage({
          action: 'START_MAINT_QUEUE',
          propId: prop.id,
          mode: 'delete',
          actionPayload: { markSold: true }
        });
      });

      card.querySelector('.rec-remove-link').addEventListener('click', async () => {
        if (!confirm(`確定要從外掛清單移除「${prop.title}」的紀錄嗎？（不會影響臉書上已發佈的貼文）`)) return;
        const nextList = list.filter((item) => item.id !== prop.id);
        await chrome.storage.local.set({ publishedProperties: nextList });
        renderRecords();
      });

      container.appendChild(card);
    });
  }

  el('recordSearchInput').addEventListener('input', renderRecords);
  el('recordStatusFilter').addEventListener('change', renderRecords);
  el('btnStopMaint').addEventListener('click', () => chrome.runtime.sendMessage({ action: 'STOP_MAINT_QUEUE' }));

  el('btnCheckExpiredNow').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ action: 'RUN_LIFECYCLE_CHECK_NOW' });
    if (res?.triggered) {
      alert(`已啟動自動清理／頂文作業（共 ${res.count} 篇）。`);
    } else {
      alert(`${res?.reason || '目前沒有到期的舊貼文'}`);
    }
  });

  // --- Tab 4: 我的名片、遠端規則同步、進階選配 ---
  el('btnSaveProfile').addEventListener('click', async () => {
    profileData = {
      footer: el('profFooter').value.trim(),
      name: el('profName').value.trim(),
      phone: el('profPhone').value.trim(),
      line: el('profLine').value.trim(),
      company: el('profCompany').value.trim()
    };
    await chrome.storage.local.set({ profileData });
    el('profileSavedMsg').classList.remove('hidden');
    setTimeout(() => el('profileSavedMsg').classList.add('hidden'), 2500);
    if (currentDraft.parsed.body && currentDraft.fullTextOverride === null) {
      el('fieldFullText').value = composeFullText(currentDraft.parsed.body, currentDraft.appendCard);
    }
  });

  el('btnSyncSelectors').addEventListener('click', async () => {
    const msgEl = el('selectorsSyncMsg');
    const url = el('remoteSelectorsUrl').value.trim() || DEFAULT_REMOTE_SELECTORS_URL;
    msgEl.classList.remove('hidden', 'error-text', 'success-text');
    msgEl.textContent = '正在從雲端檢查並同步規則...';

    const res = await chrome.runtime.sendMessage({ action: 'SYNC_REMOTE_SELECTORS', url });
    if (res?.ok) {
      msgEl.classList.add('success-text');
      msgEl.textContent = `已更新至規則 v${res.meta.version}（同步時間：${res.meta.syncedAt}）`;
      el('selectorsMetaText').textContent = `目前規則版本：v${res.meta.version}（上次同步：${res.meta.syncedAt}）`;
    } else {
      msgEl.classList.add('error-text');
      msgEl.textContent = `更新失敗：${res?.error || '無法連線'}`;
    }
  });

  el('btnResetSelectors')?.addEventListener('click', async () => {
    if (!confirm('確定要清除雲端同步規則，還原為外掛本機內建規則嗎？')) return;
    await chrome.storage.local.remove(['remoteSelectors', 'remoteSelectorsMeta', 'remoteSelectorsUrl']);
    el('remoteSelectorsUrl').value = DEFAULT_REMOTE_SELECTORS_URL;
    el('selectorsMetaText').textContent = '目前規則版本：v3.3.3（本機內建）';
    const msgEl = el('selectorsSyncMsg');
    msgEl.classList.remove('hidden', 'error-text');
    msgEl.classList.add('success-text');
    msgEl.textContent = '已還原為本機內建預設規則。';
  });

  el('btnSaveAdvanced').addEventListener('click', async () => {
    const openers = el('customOpenersInput').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const closers = el('customClosersInput').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const geminiApiKey = el('geminiApiKey').value.trim();
    customTemplates = { openers, closers };
    await chrome.storage.local.set({ customTemplates, geminiApiKey });
    await saveRotationSettingsFromUI();
    el('advancedSavedMsg').classList.remove('hidden');
    setTimeout(() => el('advancedSavedMsg').classList.add('hidden'), 2500);
  });

  // --- 背景即時訊息監聽 ---
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'ROTATION_STATE') {
      renderRotationState(msg.state);
      chrome.storage.local.get(['dailyStats', 'groupPostLog']).then((d) => {
        dailyStats = d.dailyStats || { dayKey: '', count: 0 };
        groupPostLog = d.groupPostLog || {};
        updateDailyStatsBadge();
        renderGroupList();
      });
    }
    if (msg.type === 'RECORDS_UPDATED') {
      renderRecords();
    }
    if (msg.type === 'GROUPS_UPDATED') {
      chrome.storage.local.get(['savedGroups']).then((d) => {
        savedGroups = d.savedGroups || [];
        renderGroupList();
        renderGroupIssues();
      });
    }
    if (msg.type === 'GROUP_ISSUES_UPDATED') {
      if (Array.isArray(msg.issues)) {
        groupIssuesLog = msg.issues;
        renderGroupIssues();
        renderGroupList();
      } else {
        chrome.storage.local.get(['groupIssuesLog']).then((d) => {
          groupIssuesLog = Array.isArray(d.groupIssuesLog) ? d.groupIssuesLog : [];
          renderGroupIssues();
          renderGroupList();
        });
      }
    }
    if (msg.type === 'MAINT_STATUS') {
      const bar = el('maintControlBar');
      const txt = el('maintStatusText');
      if (bar && txt) {
        bar.classList.remove('hidden');
        txt.textContent = msg.state.message;
        el('btnStopMaint').disabled = !msg.state.running;
      }
    }
  });

  // --- 啟動時載入全部本機狀態 ---
  async function loadStorage() {
    const data = await chrome.storage.local.get([
      'activeDraft',
      'propertyLibrary',
      'savedGroups',
      'groupPostLog',
      'groupIssuesLog',
      'dailyStats',
      'rotationSettings',
      'selectedRotationPropIds',
      'rotationState',
      'maintState',
      'profileData',
      'customTemplates',
      'geminiApiKey',
      'remoteSelectorsUrl',
      'remoteSelectorsMeta'
    ]);

    if (data.profileData) {
      profileData = data.profileData;
      el('profFooter').value = profileData.footer || '';
      el('profName').value = profileData.name || '';
      el('profPhone').value = profileData.phone || '';
      el('profLine').value = profileData.line || '';
      el('profCompany').value = profileData.company || '';
    }

    if (data.activeDraft) {
      currentDraft = data.activeDraft;
      if (Array.isArray(currentDraft.images) && currentDraft.images.some((x) => x && x.dataUrl)) {
        currentDraft.images = await MediaStore.migrateLegacyImages(currentDraft.images, '__current__');
        await chrome.storage.local.set({ activeDraft: currentDraft });
      }
      await hydrateDraftThumbs(currentDraft.images || []);
      if (currentDraft.folderName) {
        el('folderStatus').textContent = `已自動還原上次物件「${currentDraft.folderName}」（${(currentDraft.images || []).length} 張照片）`;
      }
    }

    propertyLibrary = Array.isArray(data.propertyLibrary) ? data.propertyLibrary : [];
    let libMigrated = false;
    for (const item of propertyLibrary) {
      if (item && Array.isArray(item.images) && item.images.some((x) => x && x.dataUrl)) {
        item.images = await MediaStore.migrateLegacyImages(item.images, item.id);
        libMigrated = true;
      }
    }
    if (libMigrated) {
      await chrome.storage.local.set({ propertyLibrary });
    }

    let slimRotationState = data.rotationState || null;
    if (slimRotationState && Array.isArray(slimRotationState.tasks) && slimRotationState.tasks.some((t) => t && t.property)) {
      const isInactive = ['idle', 'completed', 'stopped', 'blocked_anomaly'].includes(slimRotationState.status);
      if (isInactive) {
        slimRotationState = RotationCore.buildSlimRotationStateForBroadcast(slimRotationState);
        await chrome.storage.local.set({ rotationState: slimRotationState });
      }
    }

    savedGroups = Array.isArray(data.savedGroups) ? data.savedGroups : [];
    groupPostLog = data.groupPostLog || {};
    groupIssuesLog = Array.isArray(data.groupIssuesLog) ? data.groupIssuesLog : [];
    dailyStats = data.dailyStats || { dayKey: '', count: 0 };
    rotationSettings = RotationCore.sanitizeOptions(data.rotationSettings || {});
    if (Array.isArray(data.selectedRotationPropIds)) {
      selectedRotationPropIds = new Set(data.selectedRotationPropIds);
    }

    if (data.customTemplates) {
      customTemplates = data.customTemplates;
      el('customOpenersInput').value = (customTemplates.openers || []).join('\n');
      el('customClosersInput').value = (customTemplates.closers || []).join('\n');
    }
    if (data.geminiApiKey) el('geminiApiKey').value = data.geminiApiKey;
    el('remoteSelectorsUrl').value = data.remoteSelectorsUrl || DEFAULT_REMOTE_SELECTORS_URL;
    if (data.remoteSelectorsMeta) {
      el('selectorsMetaText').textContent = `目前規則版本：v${data.remoteSelectorsMeta.version}（上次同步：${data.remoteSelectorsMeta.syncedAt}）`;
    }

    applySettingsToUI(rotationSettings);
    syncDraftToUI();
    renderPropertyLibrary();
    renderGroupList();
    renderGroupIssues();
    renderRecords();
    renderRotationState(RotationCore.buildSlimRotationStateForBroadcast(slimRotationState));

    if (data.maintState && data.maintState.running) {
      el('maintControlBar').classList.remove('hidden');
      el('maintStatusText').textContent = data.maintState.lastMessage || '';
      el('btnStopMaint').disabled = false;
    }
  }

  loadStorage();
})();
