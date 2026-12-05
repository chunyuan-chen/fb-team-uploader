/**
 * content.js (v3.0)
 * 注入於 https://*.facebook.com/*
 * 支援：
 * 1. Marketplace 自動填表與發佈點擊記錄
 * 2. 社團發文（含買賣型社團切換、首圖輪換與照片防重複微調、真半自動確認監聽）
 * 3. C1 精準貼文網址捕捉（過濾置頂文）與待審核狀態辨識
 * 4. A4 臉書風控／驗證警告即時偵測
 * 5. B1 一鍵捲動掃描已加入 FB 社團清單
 * 6. C2 貼文維護（編輯改價、留言推文／賀成交、刪除貼文）
 */

(() => {
  if (window.__FB_TEAM_UPLOADER_LOADED__) return;
  window.__FB_TEAM_UPLOADER_LOADED__ = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SELECTORS = () => window.FB_SELECTORS || window.FB_DEFAULT_SELECTORS;
  window.__FB_STAGED_IMAGES__ = window.__FB_STAGED_IMAGES__ || new Map();

  function dataUrlToBlob(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') {
      return new Blob([], { type: 'image/jpeg' });
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return new Blob([], { type: 'image/jpeg' });
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binStr = atob(body);
    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('fb-team-uploader-toast');
    if (!container) {
      container = document.createElement('div');
      container.id = 'fb-team-uploader-toast';
      Object.assign(container.style, {
        position: 'fixed',
        top: '72px',
        right: '20px',
        zIndex: '999999',
        maxWidth: '390px',
        padding: '12px 16px',
        borderRadius: '10px',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        fontSize: '14px',
        fontWeight: '600',
        lineHeight: '1.5',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        transition: 'opacity 0.3s ease',
        color: '#ffffff',
        pointerEvents: 'none'
      });
      document.body.appendChild(container);
    }
    const bgMap = {
      info: '#0a5c44',
      success: '#0f766e',
      warn: '#b45309',
      error: '#b91c1c'
    };
    container.style.background = bgMap[type] || bgMap.info;
    container.style.opacity = '1';
    container.textContent = message;

    clearTimeout(window.__FB_UPLOADER_TOAST_TIMER__);
    window.__FB_UPLOADER_TOAST_TIMER__ = setTimeout(() => {
      container.style.opacity = '0';
    }, 7500);
  }

  // A4: 檢查頁面上或彈窗中是否出現臉書風控 / 限制 / 驗證提示
  function checkPageForAnomaly() {
    if (location.href.includes('/checkpoint/')) {
      return '帳號進入臉書安全驗證頁面 (/checkpoint/)';
    }
    const keywords = SELECTORS().anomalyKeywords || [];
    const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]'));
    const checkTargets = dialogs.map((d) => d.innerText || '');
    checkTargets.push((document.body?.innerText || '').slice(0, 3500));

    for (const txt of checkTargets) {
      const lower = txt.toLowerCase();
      for (const kw of keywords) {
        if (kw && lower.includes(kw.toLowerCase())) {
          return `偵測到臉書限制或驗證提示：「${kw}」`;
        }
      }
    }
    return null;
  }

  // 監聽 Marketplace「發佈」按鈕點擊，自動記錄該筆商品已發佈
  document.addEventListener('click', (e) => {
    if (!location.href.includes('/marketplace/create')) return;
    const btn = e.target.closest('div[role="button"], button');
    if (!btn) return;
    const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
    if (label === '發佈' || label === 'Publish') {
      const meta = window.__LAST_MP_PAYLOAD_META__ || {};
      chrome.runtime.sendMessage({
        type: 'RECORD_PUBLISHED_ITEM',
        record: {
          platform: 'marketplace',
          title: meta.title || document.querySelector('input[type="text"]')?.value || 'Marketplace 房屋商品',
          priceWan: meta.priceWan || '',
          roadAddress: meta.roadAddress || '',
          groupName: 'FB Marketplace（含同步社團）',
          url: 'https://www.facebook.com/marketplace/you/selling'
        }
      }).catch(() => {});
    }
  }, true);

  function setReactInputValue(el, value, blurAfter = true) {
    if (!el || value === undefined || value === null || value === '') return false;
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    el.focus();
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(el, String(value));
    } else {
      el.value = String(value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (blurAfter) {
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    return true;
  }

  async function pasteTextToEditable(el, text) {
    if (!el || !text) return false;
    el.focus();
    await sleep(150);
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(100);

    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(pasteEvent);

    await sleep(220);
    if (!el.innerText || el.innerText.trim().length < 2) {
      document.execCommand('insertText', false, text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    }
    return true;
  }

  function findFileInput(root = document) {
    for (const sel of SELECTORS().fileInput) {
      const inputs = Array.from(root.querySelectorAll(sel));
      if (inputs.length > 0) return inputs[inputs.length - 1];
    }
    return null;
  }

  // 防呆 3: 若發文彈窗尚未載入圖片上傳欄位，嘗試點擊「相片／影片」按鈕喚出
  async function ensureFileInputInRoot(root = document) {
    let fileInput = findFileInput(root);
    if (fileInput) return fileInput;

    const photoLabels = SELECTORS().composerPhotoButtonLabels || ['相片／影片', '相片/影片', 'Photo/video'];
    const btns = Array.from(root.querySelectorAll('div[role="button"], button'));
    const photoBtn = btns.find((btn) => {
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const aria = (btn.getAttribute('aria-label') || '').trim();
      const txt = (btn.innerText || '').trim();
      return photoLabels.some((kw) => aria === kw || aria.includes(kw) || txt === kw || txt.includes(kw));
    });

    if (photoBtn) {
      photoBtn.click();
      for (let i = 0; i < 10; i++) {
        await sleep(250);
        fileInput = findFileInput(root);
        if (fileInput) return fileInput;
      }
    }
    return null;
  }

  // A5: 首圖輪換排序
  function reorderCoverImages(imageList, coverOffset = 0) {
    if (!Array.isArray(imageList) || imageList.length <= 1 || !coverOffset) {
      return imageList || [];
    }
    const idx = coverOffset % Math.min(3, imageList.length);
    if (idx === 0) return imageList;
    const copy = imageList.slice();
    const [picked] = copy.splice(idx, 1);
    copy.unshift(picked);
    return copy;
  }

  // A5: 離屏 Canvas 對圖片右下角 1px 做 ±1 RGB 微調 + 隨機 JPEG 品質，避開臉書重複圖片指紋
  // v3.1: 支援直接吃二進位 Blob（ObjectURL 讀完即釋放，大幅省記憶體）
  function mutateImageBlobForAntiDup(source) {
    return new Promise((resolve) => {
      const isBlob = typeof Blob !== 'undefined' && source instanceof Blob;
      const objUrl = isBlob ? URL.createObjectURL(source) : null;
      const cleanup = () => {
        if (objUrl) {
          try { URL.revokeObjectURL(objUrl); } catch {}
        }
      };
      const fallback = () => {
        if (isBlob) return source;
        return dataUrlToBlob(source);
      };

      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.width || 1;
          canvas.height = img.height || 1;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          cleanup();
          const x = Math.max(0, canvas.width - 1);
          const y = Math.max(0, canvas.height - 1);
          const pixel = ctx.getImageData(x, y, 1, 1);
          const delta = Math.random() > 0.5 ? 1 : -1;
          pixel.data[0] = Math.min(255, Math.max(0, pixel.data[0] + delta));
          pixel.data[1] = Math.min(255, Math.max(0, pixel.data[1] - delta));
          ctx.putImageData(pixel, x, y);
          const q = 0.81 + Math.random() * 0.04;
          canvas.toBlob((blob) => {
            if (blob) return resolve(blob);
            resolve(fallback());
          }, 'image/jpeg', q);
        } catch {
          cleanup();
          resolve(fallback());
        }
      };
      img.onerror = () => {
        cleanup();
        resolve(fallback());
      };
      img.src = objUrl || source;
    });
  }

  async function uploadImagesToFB(imageList, root = document, options = {}) {
    if (!imageList || imageList.length === 0) return { uploaded: 0 };

    const fileInput = await ensureFileInputInRoot(root);
    if (!fileInput) {
      throw new Error('找不到發文彈窗的圖片上傳欄位（此社團可能不允許附圖或介面尚未載入）。');
    }

    const ordered = reorderCoverImages(imageList, options.coverOffset || 0);
    const dt = new DataTransfer();

    for (let i = 0; i < ordered.length; i++) {
      const img = ordered[i];
      const source = img.blob instanceof Blob ? img.blob : img.dataUrl;
      let blob;
      if (options.antiDupImage) {
        blob = await mutateImageBlobForAntiDup(source);
      } else if (img.blob instanceof Blob) {
        blob = img.blob;
      } else {
        blob = dataUrlToBlob(img.dataUrl);
      }
      const baseName = img.name || `image_${i + 1}.jpg`;
      const extName = options.antiDupImage ? baseName.replace(/\.[^.]+$/, '') + '.jpg' : baseName;
      const file = new File([blob], extName, { type: blob.type || img.type || 'image/jpeg' });
      dt.items.add(file);
    }

    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    return { uploaded: ordered.length };
  }

  function findMarketplaceInputByLabels(labelKeywords) {
    const labels = Array.from(document.querySelectorAll('label'));
    for (const label of labels) {
      const text = (label.innerText || label.getAttribute('aria-label') || '').trim();
      if (labelKeywords.some((kw) => text === kw || text.startsWith(kw))) {
        const field = label.querySelector('input:not([type="file"]):not([type="hidden"]), textarea');
        if (field) return field;
      }
    }

    const fields = Array.from(document.querySelectorAll('input:not([type="file"]):not([type="hidden"]), textarea'));
    for (const field of fields) {
      const aria = (field.getAttribute('aria-label') || '').trim();
      const ph = (field.getAttribute('placeholder') || '').trim();
      if (labelKeywords.some((kw) => aria === kw || aria.includes(kw) || ph.includes(kw))) {
        return field;
      }
    }
    return null;
  }

  async function selectDropdownOption(labelKeywords, optionKeywords) {
    const triggers = Array.from(document.querySelectorAll('label[role="combobox"], div[role="combobox"], label, div[role="button"]'));
    const target = triggers.find((el) => {
      const txt = (el.getAttribute('aria-label') || el.innerText || '').trim();
      if (!txt || txt.length > 40) return false;
      return labelKeywords.some((kw) => txt === kw || txt.startsWith(kw));
    });
    if (!target) return false;

    const currentTxt = (target.innerText || '').trim();
    if (optionKeywords.some((opt) => currentTxt.includes(opt))) {
      return true;
    }

    target.scrollIntoView({ behavior: 'instant', block: 'center' });
    target.click();
    await sleep(600);

    const options = Array.from(document.querySelectorAll('div[role="option"], div[role="menuitem"], div[role="menuitemradio"], span'));
    const match = options.find((opt) => {
      const rect = opt.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const txt = (opt.innerText || '').trim();
      return optionKeywords.includes(txt);
    });

    if (match) {
      match.click();
      await sleep(500);
      return true;
    }
    return false;
  }

  async function ensureMoreDetailsExpanded() {
    let descEl = findMarketplaceInputByLabels(SELECTORS().marketplaceFieldLabels.description);
    if (descEl) return descEl;

    const buttons = Array.from(document.querySelectorAll('div[role="button"], span'));
    const moreBtn = buttons.find((el) => {
      const txt = (el.innerText || '').trim();
      return SELECTORS().moreDetailsLabels.some((kw) => txt === kw || txt.startsWith(kw));
    });
    if (moreBtn) {
      moreBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
      moreBtn.click();
      await sleep(600);
    }

    descEl = findMarketplaceInputByLabels(SELECTORS().marketplaceFieldLabels.description);
    if (!descEl) {
      const textareas = Array.from(document.querySelectorAll('textarea'));
      if (textareas.length > 0) descEl = textareas[0];
    }
    return descEl;
  }

  async function waitForMarketplaceForm(maxWaitMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (findFileInput(document) && document.querySelectorAll('label').length >= 3) {
        return true;
      }
      await sleep(400);
    }
    return Boolean(findFileInput(document));
  }

  async function fillLocationAndSelectSuggestion(locEl, locationText) {
    setReactInputValue(locEl, locationText, false);
    await sleep(1100);

    for (const sel of SELECTORS().locationDropdownOptions) {
      const opts = Array.from(document.querySelectorAll(sel)).filter((o) => {
        const rect = o.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && (o.innerText || '').trim().length > 0;
      });
      if (opts.length > 0) {
        opts[0].click();
        await sleep(300);
        return true;
      }
    }
    locEl.dispatchEvent(new Event('blur', { bubbles: true }));
    return false;
  }

  async function handleFillMarketplace(payload) {
    const stagedToken = payload?.stagedImageToken || null;
    try {
      const anomaly = checkPageForAnomaly();
      if (anomaly) {
        showToast(`🛑 ${anomaly}`, 'error');
        return { ok: false, anomaly: true, error: anomaly };
      }

      showToast('⏳ 正在等待 Marketplace 表單載入...', 'info');
      await waitForMarketplaceForm(10000);

      const filled = [];
      const { parsed, fullText, mode } = payload;
      const images = stagedToken && window.__FB_STAGED_IMAGES__.has(stagedToken)
        ? window.__FB_STAGED_IMAGES__.get(stagedToken)
        : (payload.images || []);

      window.__LAST_MP_PAYLOAD_META__ = {
        title: parsed.title,
        priceWan: parsed.priceWan || (parsed.price ? String(Math.round(Number(parsed.price) / 10000)) : ''),
        roadAddress: parsed.roadAddress || parsed.location || ''
      };

      const fieldMap = mode === 'rental'
        ? [
            { key: 'bedrooms', val: parsed.bedrooms, name: '臥房數' },
            { key: 'bathrooms', val: parsed.bathrooms, name: '衛浴數' },
            { key: 'price', val: parsed.price, name: '價格' },
            { key: 'area', val: parsed.area, name: '坪數' }
          ]
        : [
            { key: 'title', val: parsed.title, name: '標題' },
            { key: 'price', val: parsed.price, name: '價格' }
          ];

      for (const item of fieldMap) {
        if (!item.val) continue;
        const el = findMarketplaceInputByLabels(SELECTORS().marketplaceFieldLabels[item.key]);
        if (el) {
          setReactInputValue(el, item.val);
          filled.push(item.name);
          await sleep(200);
        }
      }

      if (mode !== 'rental') {
        const catOk = await selectDropdownOption(
          SELECTORS().marketplaceDropdowns.categoryLabel,
          SELECTORS().marketplaceDropdowns.categoryDefaultOption
        );
        if (catOk) filled.push('類別(其他商品)');

        const condOk = await selectDropdownOption(
          SELECTORS().marketplaceDropdowns.conditionLabel,
          SELECTORS().marketplaceDropdowns.conditionDefaultOption
        );
        if (condOk) filled.push('狀況(全新)');
      }

      if (fullText) {
        const descEl = await ensureMoreDetailsExpanded();
        if (descEl) {
          setReactInputValue(descEl, fullText);
          filled.push('說明');
          await sleep(250);
        }
      }

      if (parsed.location) {
        const locEl = findMarketplaceInputByLabels(SELECTORS().marketplaceFieldLabels.location);
        if (locEl) {
          const picked = await fillLocationAndSelectSuggestion(locEl, parsed.location);
          filled.push(picked ? '地點(已選建議)' : '地點(行政區)');
        }
      }

      let imgCount = 0;
      if (images && images.length > 0) {
        try {
          const res = await uploadImagesToFB(images, document, { antiDupImage: false, coverOffset: 0 });
          imgCount = res.uploaded;
        } catch (e) {
          showToast(`⚠️ 已填欄位（${filled.join('、')}），但圖片上傳失敗：${e.message}`, 'warn');
          return { ok: true, filled, imgCount: 0, warning: e.message };
        }
      }

      showToast(`✅ 全部填入完成（${filled.join('、')}）＋ ${imgCount} 張照片！請檢查後手動按「下一步 / 發佈」。`, 'success');
      return { ok: true, filled, imgCount };
    } finally {
      if (stagedToken) {
        window.__FB_STAGED_IMAGES__.delete(stagedToken);
      }
    }
  }

  // 防呆 1: 嚴格驗證只抓取「社團發文彈窗」內的輸入框，徹底封鎖貼文底下留言框／聊天框
  function findValidGroupComposerDialogTextbox() {
    const postLabels = SELECTORS().groupPostButtonLabels || ['發佈', '張貼', 'Post'];
    const titleKeywords = SELECTORS().groupDialogTitleKeywords || ['建立貼文', '建立公開貼文', 'Create post', 'Create a public post'];
    const excludeLabels = (SELECTORS().commentTextboxExcludeLabels || [
      '留言', '回覆', '撰寫公開留言', '寫留言', '身分留言',
      'comment', 'reply', 'write a comment', '傳送訊息', 'message', '搜尋', 'search'
    ]).map((s) => String(s).toLowerCase());

    const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]'));
    for (const dialog of dialogs) {
      if (dialog.closest('div[role="article"]')) continue;
      const dRect = dialog.getBoundingClientRect();
      if (dRect.width === 0 || dRect.height === 0) continue;

      const hasPostBtn = Array.from(dialog.querySelectorAll('div[role="button"], button')).some((btn) => {
        const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
        return postLabels.includes(label);
      });
      const headerSnippet = (dialog.innerText || '').slice(0, 120).toLowerCase();
      const hasComposerTitle = titleKeywords.some((kw) => kw && headerSnippet.includes(kw.toLowerCase()));
      if (!hasPostBtn && !hasComposerTitle) continue;

      const boxes = Array.from(dialog.querySelectorAll('div[role="textbox"][contenteditable="true"]'));
      for (const box of boxes) {
        if (box.closest('div[role="article"]')) continue;
        const bRect = box.getBoundingClientRect();
        if (bRect.width === 0 || bRect.height === 0) continue;

        const hint = `${box.getAttribute('aria-label') || ''} ${box.getAttribute('aria-placeholder') || ''}`.toLowerCase();
        if (excludeLabels.some((kw) => kw && hint.includes(kw))) {
          continue;
        }
        return box;
      }
    }
    return null;
  }

  // 等待社團主內容區塊實際完成渲染（避免背景分頁被節流時尚未載入完成就誤判）
  async function waitForGroupMainReady(timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (findValidGroupComposerDialogTextbox()) return true;
      const mainRoot = document.querySelector('div[role="main"]');
      const txtLen = (mainRoot?.innerText || '').trim().length;
      if (mainRoot && txtLen > 40) {
        return true;
      }
      await sleep(300);
    }
    return false;
  }

  // 偵測社團本身是否無法發文（未加入、審核中、僅限管理員發文、已暫停/封存、無法查看、需同意規則）
  function detectUnpostableGroup() {
    const signals = SELECTORS().groupUnpostableSignals || {};
    const notJoinedButtons = (signals.notJoinedButtons || []).map((s) => String(s).toLowerCase());
    const pendingJoinButtons = (signals.pendingJoinButtons || []).map((s) => String(s).toLowerCase());
    const adminOnlyKeywords = (signals.adminOnlyKeywords || []).map((s) => String(s).toLowerCase());
    const pausedOrUnavailableKeywords = (signals.pausedOrUnavailableKeywords || []).map((s) => String(s).toLowerCase());
    const rulesRequiredKeywords = (signals.rulesRequiredKeywords || []).map((s) => String(s).toLowerCase());

    const mainRoot = document.querySelector('div[role="main"]') || document.body;
    const isInPostOrSidebar = (el) => Boolean(el.closest('div[role="article"], div[role="complementary"]'));

    // 1. 檢查社團頁首主要按鈕（加入社團 / 取消申請）
    const headerButtons = Array.from(mainRoot.querySelectorAll('div[role="button"], button'));
    for (const btn of headerButtons) {
      if (isInPostOrSidebar(btn)) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.top < 0 || rect.top > 720) continue;
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim().toLowerCase();
      if (!label || label.length > 30) continue;

      if (notJoinedButtons.includes(label)) {
        return {
          reasonCode: 'not_joined',
          reasonLabel: '尚未加入社團',
          detail: `偵測到「${(btn.innerText || btn.getAttribute('aria-label') || '').trim()}」按鈕，尚未加入此社團，已自動略過。`
        };
      }
      if (pendingJoinButtons.includes(label)) {
        return {
          reasonCode: 'pending_join',
          reasonLabel: '入社審核中',
          detail: `偵測到「${(btn.innerText || btn.getAttribute('aria-label') || '').trim()}」按鈕，入社申請尚待審核，已自動略過。`
        };
      }
    }

    // 2. 收集非貼文內容區的提示文字（避免別人貼文內文誤觸）
    const noticeChunks = [];
    const textNodes = Array.from(mainRoot.querySelectorAll('h1, h2, h3, span, p, div[role="status"], div[role="alert"]'));
    for (const node of textNodes) {
      if (isInPostOrSidebar(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.top < 0 || rect.top > 1200) continue;
      const txt = (node.innerText || '').trim();
      if (txt && txt.length <= 160) {
        noticeChunks.push(txt);
      }
    }
    if (noticeChunks.length === 0 && document.body) {
      noticeChunks.push((document.body.innerText || '').slice(0, 1800));
    }
    const noticeTextLower = noticeChunks.join('\n').toLowerCase();

    const findMatch = (keywords) => {
      for (const kw of keywords) {
        if (kw && noticeTextLower.includes(kw)) return kw;
      }
      return null;
    };

    const pausedHit = findMatch(pausedOrUnavailableKeywords);
    if (pausedHit) {
      return {
        reasonCode: 'paused_or_unavailable',
        reasonLabel: '社團已暫停／無法查看',
        detail: `社團頁面顯示「${pausedHit}」，目前無法發文，已自動略過。`
      };
    }

    const adminHit = findMatch(adminOnlyKeywords);
    if (adminHit) {
      return {
        reasonCode: 'admin_only',
        reasonLabel: '僅限管理員發文',
        detail: `社團頁面顯示「${adminHit}」，一般成員無法發文，已自動略過。`
      };
    }

    const rulesHit = findMatch(rulesRequiredKeywords);
    if (rulesHit) {
      return {
        reasonCode: 'rules_required',
        reasonLabel: '需先同意社團規則',
        detail: `社團頁面顯示「${rulesHit}」，請先進入社團確認規則，已自動略過。`
      };
    }

    return null;
  }

  // A6 + 防呆 2: 只鎖定社團頂部發文入口（支援買賣型社團切換「展開討論」與不可發文偵測），絕不誤點別人貼文內文字
  async function ensureGroupComposerOpen() {
    await waitForGroupMainReady(6000);

    let textbox = findValidGroupComposerDialogTextbox();
    if (textbox) return { textbox, unpostable: null };

    window.scrollTo({ top: 0, behavior: 'instant' });
    await sleep(300);

    const isInsidePostOrSidebar = (el) => Boolean(
      el.closest('div[role="article"], div[role="complementary"]')
    );
    const isInsideExcludedTriggerZone = (el) => Boolean(
      el.closest('div[role="article"], div[role="complementary"], div[role="navigation"]')
    );
    const getMainRoot = () => document.querySelector('div[role="main"]') || document.body;

    const clickTopComposerTrigger = (maxTopOverride) => {
      const mainRoot = getMainRoot();
      const triggers = SELECTORS().groupComposerTriggers || [];
      const maxTop = maxTopOverride || Math.max(1500, window.innerHeight * 1.8);
      const candidates = Array.from(mainRoot.querySelectorAll('div[role="button"], a[role="button"], span'));
      for (const el of candidates) {
        if (isInsideExcludedTriggerZone(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.top < 0 || rect.top > maxTop) continue;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
        if (!txt || txt.length > 40) continue;
        if (triggers.some((kw) => kw && txt.toLowerCase().includes(String(kw).toLowerCase()))) {
          (el.closest('div[role="button"], a[role="button"]') || el).click();
          return true;
        }
      }
      return false;
    };

    const clickBuySellDiscussionTab = () => {
      const mainRoot = getMainRoot();
      const tabLabels = (SELECTORS().buySellDiscussionTabs || []).map((s) => String(s).toLowerCase());
      const discCandidates = Array.from(mainRoot.querySelectorAll('div[role="button"], a[role="tab"], a[role="link"], span'));
      for (const el of discCandidates) {
        if (isInsidePostOrSidebar(el)) continue;
        const clickable = el.closest('div[role="button"], a[role="tab"], a[role="link"]') || el;
        if (clickable.getAttribute('aria-selected') === 'true') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.top < 0 || rect.top > 950) continue;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
        if (!txt || txt.length > 24) continue;
        const lower = txt.toLowerCase();
        if (tabLabels.some((kw) => lower === kw)) {
          clickable.click();
          return true;
        }
      }
      return false;
    };

    const pollForComposerDialog = async (rounds = 24) => {
      for (let i = 0; i < rounds; i++) {
        await sleep(250);
        const found = findValidGroupComposerDialogTextbox();
        if (found) return found;
      }
      return null;
    };

    // 1. 直接嘗試點擊頂部發文入口
    if (clickTopComposerTrigger()) {
      textbox = await pollForComposerDialog(24);
      if (textbox) return { textbox, unpostable: null };
    }

    // 2. 若找不到入口，先檢查是否為「不可發文社團」，命中即刻略過不空等
    const earlyUnpostable = detectUnpostableGroup();
    if (earlyUnpostable) {
      return { textbox: null, unpostable: earlyUnpostable };
    }

    // 3. 嘗試切換買賣型社團「展開討論 / 討論」分頁
    if (clickBuySellDiscussionTab()) {
      await sleep(1400);
      textbox = findValidGroupComposerDialogTextbox();
      if (textbox) return { textbox, unpostable: null };
      if (clickTopComposerTrigger()) {
        textbox = await pollForComposerDialog(24);
        if (textbox) return { textbox, unpostable: null };
      }
    }

    // 4. 若封面圖＋置頂公告較高，稍微往下捲動再找一次
    window.scrollTo({ top: 450, behavior: 'instant' });
    await sleep(600);
    if (clickTopComposerTrigger()) {
      textbox = await pollForComposerDialog(16);
      if (textbox) return { textbox, unpostable: null };
    }

    // 5. 捲回頂部最後重試一次
    window.scrollTo({ top: 0, behavior: 'instant' });
    await sleep(600);
    if (clickTopComposerTrigger()) {
      textbox = await pollForComposerDialog(16);
      if (textbox) return { textbox, unpostable: null };
    }

    return { textbox: null, unpostable: detectUnpostableGroup() };
  }

  // C1: 精準捕捉剛發佈的貼文網址（排除置頂貼文＋辨識待審核狀態）
  function findLatestPublishedPostResult(titleText, roadAddress) {
    const groupBaseUrl = location.href.split('?')[0].replace(/\/+$/, '') + '/';
    const bodySnippet = (document.body?.innerText || '').slice(0, 3500).toLowerCase();
    const pendingKeywords = SELECTORS().pendingApprovalKeywords || [];

    for (const kw of pendingKeywords) {
      if (kw && bodySnippet.includes(kw.toLowerCase())) {
        return { postUrl: groupBaseUrl, postStatus: 'pending', urlUncertain: false };
      }
    }

    const pinnedKeywords = SELECTORS().pinnedPostKeywords || [];
    const matchHints = [];
    if (titleText && titleText.trim().length >= 4) matchHints.push(titleText.trim().slice(0, 14));
    if (roadAddress && roadAddress.trim().length >= 4) matchHints.push(roadAddress.trim().slice(0, 12));

    const articles = Array.from(document.querySelectorAll('div[role="article"]'));
    for (const art of articles) {
      const artText = art.innerText || '';
      if (!artText) continue;

      // 明確跳過置頂 / 精選貼文
      if (pinnedKeywords.some((kw) => artText.slice(0, 160).includes(kw))) {
        continue;
      }

      const matched = matchHints.some((hint) => artText.includes(hint));
      if (!matched) continue;

      const link = art.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="multi_permalinks="]');
      if (link && link.href && link.href.includes('facebook.com')) {
        return {
          postUrl: link.href.split('?')[0],
          postStatus: 'active',
          urlUncertain: false
        };
      }
    }

    return {
      postUrl: groupBaseUrl,
      postStatus: 'active',
      urlUncertain: true
    };
  }

  // A6: 真半自動模式監聽器 — 偵測夥伴點擊「發佈」或關閉彈窗後通知背景繼續輪播
  function watchManualGroupPublish(taskMeta) {
    if (window.__FB_MANUAL_WATCHER_CLEANUP__) {
      window.__FB_MANUAL_WATCHER_CLEANUP__();
    }

    let settled = false;
    let pollTimer = null;

    const cleanup = () => {
      document.removeEventListener('click', onClick, true);
      if (pollTimer) clearInterval(pollTimer);
      window.__FB_MANUAL_WATCHER_CLEANUP__ = null;
    };
    window.__FB_MANUAL_WATCHER_CLEANUP__ = cleanup;

    const finish = async (reason) => {
      if (settled) return;
      settled = true;
      cleanup();
      await sleep(3200);
      const anomaly = checkPageForAnomaly();
      if (anomaly) {
        chrome.runtime.sendMessage({
          type: 'MANUAL_POST_DONE',
          taskId: taskMeta.taskId,
          anomaly: true,
          error: anomaly
        }).catch(() => {});
        return;
      }
      const res = findLatestPublishedPostResult(taskMeta.title, taskMeta.roadAddress);
      showToast(
        res.postStatus === 'pending'
          ? '⏳ 貼文已送出等待管理員審核，外掛已自動記錄並準備下一個社團'
          : `🚀 已記錄社團貼文（${reason}），準備安全冷卻倒數...`,
        'success'
      );
      chrome.runtime.sendMessage({
        type: 'MANUAL_POST_DONE',
        taskId: taskMeta.taskId,
        postUrl: res.postUrl,
        postStatus: res.postStatus,
        urlUncertain: res.urlUncertain,
        groupName: taskMeta.groupName
      }).catch(() => {});
    };

    const onClick = (e) => {
      const btn = e.target.closest('div[role="button"], button');
      if (!btn) return;
      const inDialog = btn.closest('div[role="dialog"]');
      if (!inDialog) return;
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
      if (SELECTORS().groupPostButtonLabels.includes(label)) {
        finish('偵測到手動發佈');
      }
    };
    document.addEventListener('click', onClick, true);

    // 備援輪詢：若發文彈窗已消失，表示可能已完成送出
    let hadDialog = Boolean(findValidGroupComposerDialogTextbox());
    pollTimer = setInterval(() => {
      const hasDialogNow = Boolean(findValidGroupComposerDialogTextbox());
      if (hadDialog && !hasDialogNow) {
        finish('貼文已送出');
      }
      hadDialog = hasDialogNow;
    }, 1000);
  }

  async function handleFillGroupPost(payload) {
    const stagedToken = payload?.stagedImageToken || null;
    try {
      const preAnomaly = checkPageForAnomaly();
      if (preAnomaly) {
        showToast(`🛑 ${preAnomaly}`, 'error');
        return { ok: false, anomaly: true, error: preAnomaly };
      }

      showToast('⏳ 正在開啟社團發文框並填入圖文...', 'info');
      const openResult = await ensureGroupComposerOpen();
      const textbox = openResult?.textbox || null;
      const unpostable = openResult?.unpostable || null;
      if (!textbox) {
        const afterAnomaly = checkPageForAnomaly();
        if (afterAnomaly) {
          showToast(`🛑 ${afterAnomaly}`, 'error');
          return { ok: false, anomaly: true, error: afterAnomaly };
        }
        if (unpostable) {
          showToast(`⏭️ ${unpostable.reasonLabel}：${unpostable.detail}`, 'warn');
          return {
            ok: false,
            skippedUnpostable: true,
            reasonCode: unpostable.reasonCode,
            reasonLabel: unpostable.reasonLabel,
            error: unpostable.detail
          };
        }
        const msg = '找不到社團發文入口（可能介面載入逾時或社團版型特殊，已安全略過避免誤發至別人貼文）。';
        showToast(`❌ ${msg}`, 'error');
        return {
          ok: false,
          skippedUnpostable: false,
          retryable: true,
          reasonCode: 'composer_not_found',
          reasonLabel: '找不到發文入口／逾時',
          error: msg
        };
      }

      // 防呆 4: 雙重確認輸入框確實位於發文彈窗內
      const dialogRoot = textbox.closest('div[role="dialog"]');
      if (!dialogRoot) {
        const msg = '偵測到輸入框不在社團發文彈窗內，已中止填入以避免誤貼至他人貼文。';
        showToast(`❌ ${msg}`, 'error');
        throw new Error(msg);
      }

      await pasteTextToEditable(textbox, payload.fullText);
      await sleep(450);

      const images = stagedToken && window.__FB_STAGED_IMAGES__.has(stagedToken)
        ? window.__FB_STAGED_IMAGES__.get(stagedToken)
        : (payload.images || []);

      let imgCount = 0;
      if (images && images.length > 0) {
        const res = await uploadImagesToFB(images, dialogRoot, {
          antiDupImage: payload.antiDupImage !== false,
          coverOffset: payload.coverOffset || 0
        });
        imgCount = res.uploaded;
        await sleep(1800);
      }

      const groupTitle = (document.title || '').replace(/\s*\|\s*Facebook.*$/i, '').trim() || 'FB 社團';

      if (payload.autoSubmit) {
        const dialogRoot = textbox.closest('div[role="dialog"]') || document;
        const buttons = Array.from(dialogRoot.querySelectorAll('div[role="button"], button'));
        const postBtn = buttons.find((btn) => {
          const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
          return SELECTORS().groupPostButtonLabels.includes(label) && btn.getAttribute('aria-disabled') !== 'true';
        });
        if (postBtn) {
          postBtn.click();
          await sleep(3600);

          const postAnomaly = checkPageForAnomaly();
          if (postAnomaly) {
            showToast(`🛑 ${postAnomaly}`, 'error');
            return { ok: false, anomaly: true, error: postAnomaly };
          }

          const cap = findLatestPublishedPostResult(payload.parsed?.title, payload.parsed?.roadAddress || payload.parsed?.location);
          showToast(
            cap.postStatus === 'pending'
              ? `⏳ 已送出至社團，目前等待管理員審核（${imgCount} 張照片）`
              : `🚀 已自動送出社團貼文（含 ${imgCount} 張照片）！`,
            'success'
          );
          return {
            ok: true,
            submitted: true,
            imgCount,
            postUrl: cap.postUrl,
            postStatus: cap.postStatus,
            urlUncertain: cap.urlUncertain,
            groupName: groupTitle
          };
        }

        showToast(`⚠️ 圖文已填入（${imgCount} 張照），但找不到可點擊的「發佈」按鈕，轉為待手動送出。`, 'warn');
      }

      if (payload.watchManual) {
        watchManualGroupPublish({
          taskId: payload.taskId,
          title: payload.parsed?.title || '',
          roadAddress: payload.parsed?.roadAddress || payload.parsed?.location || '',
          groupName: payload.groupName || groupTitle
        });
        showToast(`✋ 圖文與 ${imgCount} 張照片已填入，請檢查後按「發佈」（按完外掛會自動接續輪播）`, 'info');
      } else {
        showToast(`✅ 社團文案與 ${imgCount} 張照片已填入，請確認後按「發佈」！`, 'success');
      }

      return {
        ok: true,
        submitted: false,
        waitingManual: Boolean(payload.watchManual),
        imgCount,
        postUrl: location.href.split('?')[0].replace(/\/+$/, '') + '/',
        postStatus: 'active',
        groupName: groupTitle
      };
    } finally {
      if (stagedToken) {
        window.__FB_STAGED_IMAGES__.delete(stagedToken);
      }
    }
  }

  // B1: 一鍵捲動掃描目前分頁（https://www.facebook.com/groups/joins/）已加入的所有社團
  async function handleScanJoinedGroups() {
    const anomaly = checkPageForAnomaly();
    if (anomaly) {
      return { ok: false, anomaly: true, error: anomaly };
    }

    const excludePaths = SELECTORS().joinedGroupsExcludePaths || [];
    const collected = new Map();

    const extractVisibleGroups = () => {
      const root = document.querySelector('div[role="main"]') || document.body;
      const anchors = Array.from(root.querySelectorAll('a[href*="/groups/"]'));

      for (const a of anchors) {
        const rawHref = a.getAttribute('href') || a.href || '';
        let fullUrl;
        try {
          fullUrl = new URL(rawHref, location.origin);
        } catch {
          continue;
        }
        if (!fullUrl.hostname.includes('facebook.com')) continue;

        const pathOnly = fullUrl.pathname.replace(/\/+$/, '');
        if (!pathOnly.startsWith('/groups/')) continue;

        const segments = pathOnly.split('/').filter(Boolean); // ['groups', '<slug>', ...]
        if (segments.length !== 2) continue;

        const slug = segments[1];
        if (!slug || excludePaths.some((ex) => pathOnly.toLowerCase().includes(ex.toLowerCase()))) {
          continue;
        }

        const cleanUrl = `https://www.facebook.com/groups/${slug}/`;
        let name = (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        // 清理「查看社團」或成員數雜訊
        name = name.replace(/^(查看社團|檢視社團|View group)\s*/i, '').trim();
        if (!name || name.length < 2 || /^(查看社團|檢視社團|View group|加入|已加入)$/i.test(name)) {
          continue;
        }
        // 取第一行通常就是社團名稱
        name = name.split('\n')[0].trim();
        if (name.length > 60) name = name.slice(0, 60);

        if (!collected.has(cleanUrl)) {
          collected.set(cleanUrl, { name, url: cleanUrl });
        }
      }
    };

    showToast('🔍 正在掃描您已加入的 FB 社團清單，請稍候...', 'info');
    let noNewRounds = 0;
    let prevCount = 0;

    for (let round = 0; round < 16; round++) {
      extractVisibleGroups();
      const curCount = collected.size;
      showToast(`🔍 掃描社團中（第 ${round + 1} 輪）... 已找到 ${curCount} 個社團`, 'info');

      if (curCount === prevCount && round >= 2) {
        noNewRounds++;
        if (noNewRounds >= 2) break;
      } else {
        noNewRounds = 0;
      }
      prevCount = curCount;

      window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      await sleep(1150);
    }

    extractVisibleGroups();
    window.scrollTo({ top: 0, behavior: 'smooth' });

    const groups = Array.from(collected.values());
    showToast(`✅ 掃描完成！共找到 ${groups.length} 個已加入社團（預設未勾選，請到側邊欄挑選要發的社團）`, 'success');
    return { ok: true, groups };
  }

  // --- C2: 單篇社團貼文管理（編輯內文、留言推文／賀成交、刪除貼文） ---
  async function openPostActionMenu() {
    const triggers = Array.from(document.querySelectorAll('div[role="button"][aria-label], button[aria-label]'));
    const moreBtn = triggers.find((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const aria = (el.getAttribute('aria-label') || '').trim();
      return SELECTORS().postMoreButtonLabels.some((kw) => aria.includes(kw));
    });
    if (!moreBtn) {
      throw new Error('找不到貼文右上角的「•••」動作選單（可能貼文已刪除或尚未通過社團審核）');
    }
    moreBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
    moreBtn.click();
    await sleep(700);
  }

  function clickMenuItemByLabels(labels) {
    const items = Array.from(document.querySelectorAll('div[role="menuitem"], div[role="menuitemradio"], span'));
    const target = items.find((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const txt = (el.innerText || '').trim();
      return labels.includes(txt);
    });
    if (target) {
      target.click();
      return true;
    }
    return false;
  }

  async function handleEditPost(payload) {
    const anomaly = checkPageForAnomaly();
    if (anomaly) return { ok: false, anomaly: true, error: anomaly };

    showToast('⏳ 正在開啟貼文編輯視窗...', 'info');
    await openPostActionMenu();

    const clickedEdit = clickMenuItemByLabels(SELECTORS().editPostMenuLabels);
    if (!clickedEdit) {
      throw new Error('此社團不允許編輯已發佈的貼文（選單中無「編輯貼文」）');
    }
    await sleep(1200);

    const textbox = document.querySelector(SELECTORS().groupDialogTextbox[0]) || document.querySelector(SELECTORS().groupDialogTextbox[1]);
    if (!textbox) {
      throw new Error('找不到編輯貼文文字框');
    }

    let finalText = payload.newFullText || '';
    if (!finalText && payload.oldPrice && payload.newPrice) {
      const currentContent = textbox.innerText || '';
      finalText = currentContent.split(payload.oldPrice).join(payload.newPrice);
    }

    if (!finalText) {
      throw new Error('沒有可更新的貼文內容');
    }

    await pasteTextToEditable(textbox, finalText);
    await sleep(500);

    const dialogRoot = textbox.closest('div[role="dialog"]') || document;
    const buttons = Array.from(dialogRoot.querySelectorAll('div[role="button"], button'));
    const saveBtn = buttons.find((btn) => {
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
      return SELECTORS().saveEditButtonLabels.includes(label) && btn.getAttribute('aria-disabled') !== 'true';
    });

    if (!saveBtn) {
      throw new Error('找不到「儲存」按鈕，請手動按下儲存');
    }
    saveBtn.click();
    await sleep(1500);
    showToast('✅ 已更新社團貼文價格與內容！', 'success');
    return { ok: true };
  }

  async function handleCommentPost(payload) {
    const anomaly = checkPageForAnomaly();
    if (anomaly) return { ok: false, anomaly: true, error: anomaly };

    showToast('⏳ 正在留言推文／通知...', 'info');
    let commentBox = Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"]')).find((el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      return SELECTORS().commentBoxLabels.some((kw) => aria.includes(kw));
    });

    if (!commentBox) {
      const commentBtns = Array.from(document.querySelectorAll('div[role="button"], span'));
      const btn = commentBtns.find((el) => (el.innerText || '').trim() === '留言' || (el.getAttribute('aria-label') || '').includes('留言'));
      if (btn) {
        btn.click();
        await sleep(700);
      }
      commentBox = Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"]')).find((el) => {
        const aria = (el.getAttribute('aria-label') || '').trim();
        return SELECTORS().commentBoxLabels.some((kw) => aria.includes(kw));
      });
    }

    if (!commentBox) {
      throw new Error('找不到留言輸入框（可能貼文已關閉留言功能）');
    }

    await pasteTextToEditable(commentBox, payload.commentText);
    await sleep(400);

    commentBox.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    }));
    await sleep(1500);
    showToast('✅ 已送出留言！', 'success');
    return { ok: true };
  }

  async function handleDeletePost() {
    const anomaly = checkPageForAnomaly();
    if (anomaly) return { ok: false, anomaly: true, error: anomaly };

    showToast('⏳ 正在刪除社團貼文...', 'info');
    await openPostActionMenu();

    const clickedDel = clickMenuItemByLabels(SELECTORS().deletePostMenuLabels);
    if (!clickedDel) {
      throw new Error('找不到「刪除貼文」選項');
    }
    await sleep(800);

    const dialogBtns = Array.from(document.querySelectorAll('div[role="dialog"] div[role="button"], div[role="dialog"] button'));
    const confirmBtn = dialogBtns.find((btn) => {
      const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
      return SELECTORS().confirmDeleteButtonLabels.includes(label);
    });
    if (confirmBtn) {
      confirmBtn.click();
      await sleep(1600);
    }
    showToast('🗑️ 已刪除此篇社團貼文！', 'success');
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'PING') {
      sendResponse({ ok: true });
      return false;
    }
    if (request.action === 'STAGE_IMAGES_BEGIN') {
      const store = window.__FB_STAGED_IMAGES__;
      while (store.size >= 2) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      store.set(request.token, []);
      sendResponse({ ok: true });
      return false;
    }
    if (request.action === 'STAGE_IMAGES_CHUNK') {
      const store = window.__FB_STAGED_IMAGES__;
      if (!store.has(request.token)) store.set(request.token, []);
      const list = store.get(request.token);
      for (const item of request.items || []) {
        if (!item || !item.dataUrl) continue;
        list.push({
          id: item.id,
          name: item.name || 'image.jpg',
          type: item.type || 'image/jpeg',
          blob: dataUrlToBlob(item.dataUrl)
        });
      }
      sendResponse({ ok: true, count: list.length });
      return false;
    }
    if (request.action === 'STAGE_IMAGES_CLEAR') {
      window.__FB_STAGED_IMAGES__.delete(request.token);
      sendResponse({ ok: true });
      return false;
    }
    if (request.action === 'FILL_MARKETPLACE') {
      handleFillMarketplace(request.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    if (request.action === 'FILL_GROUP_POST') {
      handleFillGroupPost(request.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    if (request.action === 'SCAN_JOINED_GROUPS') {
      handleScanJoinedGroups()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    if (request.action === 'EDIT_POST') {
      handleEditPost(request.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    if (request.action === 'COMMENT_POST') {
      handleCommentPost(request.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    if (request.action === 'DELETE_POST') {
      handleDeletePost()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });
})();
