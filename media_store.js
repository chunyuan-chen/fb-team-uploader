/**
 * media_store.js (v3.1)
 * IndexedDB 二進位圖片倉庫 ＋ 分批安全傳圖模組
 * 同時相容 SidePanel、Chrome MV3 Service Worker (importScripts) 與本機 jsc 單元測試
 * 注意：Service Worker 無 FileReader / document / Image，本模組所有執行路徑皆不使用它們
 */
(function (root) {
  const DB_NAME = 'fb_team_uploader_media_v1';
  const DB_VERSION = 1;
  const STORE_NAME = 'images';
  const INDEX_BY_OWNER = 'by_owner';

  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  let dbPromise = null;

  function genImageId(prefix = 'img') {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now()}_${rand}`;
  }

  function decodeBase64ToBytes(b64) {
    if (typeof atob === 'function') {
      const binStr = atob(b64);
      const len = binStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binStr.charCodeAt(i);
      }
      return bytes;
    }
    const clean = String(b64).replace(/[^A-Za-z0-9+/=]/g, '');
    const out = [];
    for (let i = 0; i < clean.length; i += 4) {
      const e1 = BASE64_CHARS.indexOf(clean[i]);
      const e2 = BASE64_CHARS.indexOf(clean[i + 1]);
      const e3 = BASE64_CHARS.indexOf(clean[i + 2]);
      const e4 = BASE64_CHARS.indexOf(clean[i + 3]);
      const n = (e1 << 18) | (e2 << 12) | ((e3 & 63) << 6) | (e4 & 63);
      out.push((n >> 16) & 255);
      if (clean[i + 2] !== '=' && e3 >= 0) out.push((n >> 8) & 255);
      if (clean[i + 3] !== '=' && e4 >= 0) out.push(n & 255);
    }
    return new Uint8Array(out);
  }

  function arrayBufferToBase64(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || 0);
    if (bytes.length === 0) return '';

    if (typeof btoa === 'function') {
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += CHUNK) {
        const slice = bytes.subarray(i, i + CHUNK);
        parts.push(String.fromCharCode.apply(null, slice));
      }
      return btoa(parts.join(''));
    }

    let result = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b1 = bytes[i];
      const hasB2 = i + 1 < bytes.length;
      const hasB3 = i + 2 < bytes.length;
      const b2 = hasB2 ? bytes[i + 1] : 0;
      const b3 = hasB3 ? bytes[i + 2] : 0;
      const triplet = (b1 << 16) | (b2 << 8) | b3;
      result += BASE64_CHARS[(triplet >> 18) & 63];
      result += BASE64_CHARS[(triplet >> 12) & 63];
      result += hasB2 ? BASE64_CHARS[(triplet >> 6) & 63] : '=';
      result += hasB3 ? BASE64_CHARS[triplet & 63] : '=';
    }
    return result;
  }

  function dataUrlToBlob(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') {
      return new Blob([], { type: 'image/jpeg' });
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) {
      return new Blob([], { type: 'image/jpeg' });
    }
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bytes = decodeBase64ToBytes(body);
    return new Blob([bytes], { type: mime });
  }

  async function blobToDataUrl(blob, fallbackType = 'image/jpeg') {
    if (!blob) return '';
    const buf = await blob.arrayBuffer();
    const b64 = arrayBufferToBase64(buf);
    const mime = blob.type || fallbackType || 'image/jpeg';
    return `data:${mime};base64,${b64}`;
  }

  function chunkArray(arr, chunkSize = 3) {
    if (!Array.isArray(arr) || arr.length === 0) return [];
    const size = Math.max(1, Number(chunkSize) || 1);
    const out = [];
    for (let i = 0; i < arr.length; i += size) {
      out.push(arr.slice(i, i + size));
    }
    return out;
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('此執行環境不支援 IndexedDB'));
    }
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex(INDEX_BY_OWNER, 'ownerId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('無法開啟 IndexedDB'));
      };
    });
    return dbPromise;
  }

  function txPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB 交易失敗'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB 交易已中止'));
    });
  }

  function reqPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 請求失敗'));
    });
  }

  async function putImage(record) {
    if (!record || !record.id) throw new Error('圖片紀錄缺少 id');
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      id: record.id,
      ownerId: record.ownerId || '__default__',
      name: record.name || 'image.jpg',
      type: record.type || record.blob?.type || 'image/jpeg',
      blob: record.blob,
      thumbDataUrl: record.thumbDataUrl || null,
      size: Number(record.size) || record.blob?.size || 0,
      createdAt: Number(record.createdAt) || Date.now()
    });
    await txPromise(tx);
    return record.id;
  }

  async function putImages(records = []) {
    if (!Array.isArray(records) || records.length === 0) return [];
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const ids = [];
    for (const record of records) {
      if (!record || !record.id) continue;
      store.put({
        id: record.id,
        ownerId: record.ownerId || '__default__',
        name: record.name || 'image.jpg',
        type: record.type || record.blob?.type || 'image/jpeg',
        blob: record.blob,
        thumbDataUrl: record.thumbDataUrl || null,
        size: Number(record.size) || record.blob?.size || 0,
        createdAt: Number(record.createdAt) || Date.now()
      });
      ids.push(record.id);
    }
    await txPromise(tx);
    return ids;
  }

  async function getImageById(id) {
    if (!id) return null;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const result = await reqPromise(tx.objectStore(STORE_NAME).get(id));
    return result || null;
  }

  async function getImagesByIds(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const results = await Promise.all(ids.map((id) => reqPromise(store.get(id))));
    return results.filter(Boolean);
  }

  async function getThumbsByIds(ids = []) {
    const records = await getImagesByIds(ids);
    return records.map((rec) => ({
      id: rec.id,
      name: rec.name,
      type: rec.type,
      thumbDataUrl: rec.thumbDataUrl || null
    }));
  }

  async function cloneImagesToOwner(imageIds = [], targetOwnerId) {
    if (!Array.isArray(imageIds) || imageIds.length === 0) return [];
    const records = await getImagesByIds(imageIds);
    const clonedRecords = [];
    const refs = [];
    const now = Date.now();

    for (let i = 0; i < records.length; i++) {
      const src = records[i];
      const newId = genImageId('img');
      clonedRecords.push({
        id: newId,
        ownerId: targetOwnerId || '__default__',
        name: src.name || 'image.jpg',
        type: src.type || src.blob?.type || 'image/jpeg',
        blob: src.blob,
        thumbDataUrl: src.thumbDataUrl || null,
        size: src.size || src.blob?.size || 0,
        createdAt: now + i
      });
      refs.push({
        id: newId,
        name: src.name || 'image.jpg',
        type: src.type || src.blob?.type || 'image/jpeg'
      });
    }

    if (clonedRecords.length > 0) {
      await putImages(clonedRecords);
    }
    return refs;
  }

  async function deleteImageById(id) {
    if (!id) return;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    await txPromise(tx);
  }

  async function deleteImagesByOwner(ownerId) {
    if (!ownerId) return;
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index(INDEX_BY_OWNER);
    const keys = await reqPromise(index.getAllKeys(ownerId));
    for (const k of keys || []) {
      store.delete(k);
    }
    await txPromise(tx);
  }

  async function deleteOwnersByPrefix(prefix, keepOwnerIds = []) {
    if (!prefix) return;
    const keepSet = new Set(Array.isArray(keepOwnerIds) ? keepOwnerIds : []);
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);

    await new Promise((resolve, reject) => {
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) {
          resolve();
          return;
        }
        const rec = cursor.value;
        if (rec && typeof rec.ownerId === 'string' && rec.ownerId.startsWith(prefix) && !keepSet.has(rec.ownerId)) {
          cursor.delete();
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error || new Error('清理舊圖片快照失敗'));
    });

    await txPromise(tx);
  }

  async function migrateLegacyImages(legacyImages = [], ownerId = '__default__') {
    if (!Array.isArray(legacyImages) || legacyImages.length === 0) return [];
    const refs = [];
    const toInsert = [];

    for (let i = 0; i < legacyImages.length; i++) {
      const item = legacyImages[i];
      if (!item) continue;
      if (item.id && !item.dataUrl) {
        refs.push({
          id: item.id,
          name: item.name || 'image.jpg',
          type: item.type || 'image/jpeg'
        });
        continue;
      }
      if (item.dataUrl) {
        const id = item.id || genImageId('mig');
        const blob = dataUrlToBlob(item.dataUrl);
        const thumbDataUrl = item.dataUrl.length <= 24000 ? item.dataUrl : null;
        toInsert.push({
          id,
          ownerId,
          name: item.name || `image_${i + 1}.jpg`,
          type: item.type || blob.type || 'image/jpeg',
          blob,
          thumbDataUrl,
          size: blob.size,
          createdAt: Date.now() + i
        });
        refs.push({
          id,
          name: item.name || `image_${i + 1}.jpg`,
          type: item.type || blob.type || 'image/jpeg'
        });
      }
    }

    if (toInsert.length > 0) {
      await putImages(toInsert);
    }
    return refs;
  }

  async function stageImagesToTab(tabId, imageIds = [], options = {}) {
    const ids = Array.isArray(imageIds) ? imageIds.filter(Boolean) : [];
    const limit = Number(options.limit) > 0 ? Number(options.limit) : ids.length;
    const targetIds = ids.slice(0, limit);
    const token = genImageId('stage');

    if (targetIds.length === 0) {
      return { token: null, count: 0 };
    }

    const chunkSize = Math.max(1, Number(options.chunkSize) || 3);
    const maxChunkBytes = Math.max(256 * 1024, Number(options.maxChunkBytes) || Math.floor(2.5 * 1024 * 1024));

    await chrome.tabs.sendMessage(tabId, {
      action: 'STAGE_IMAGES_BEGIN',
      token,
      total: targetIds.length
    });

    let sentCount = 0;
    try {
      const idGroups = chunkArray(targetIds, chunkSize);
      for (const groupIds of idGroups) {
        const records = await getImagesByIds(groupIds);
        let batch = [];
        let batchBytes = 0;

        for (const rec of records) {
          if (!rec || !rec.blob) continue;
          const dataUrl = await blobToDataUrl(rec.blob, rec.type);
          const itemBytes = dataUrl.length;

          if (batch.length > 0 && batchBytes + itemBytes > maxChunkBytes) {
            await chrome.tabs.sendMessage(tabId, {
              action: 'STAGE_IMAGES_CHUNK',
              token,
              items: batch
            });
            sentCount += batch.length;
            batch = [];
            batchBytes = 0;
          }

          batch.push({
            id: rec.id,
            name: rec.name || 'image.jpg',
            type: rec.type || rec.blob.type || 'image/jpeg',
            dataUrl
          });
          batchBytes += itemBytes;
        }

        if (batch.length > 0) {
          await chrome.tabs.sendMessage(tabId, {
            action: 'STAGE_IMAGES_CHUNK',
            token,
            items: batch
          });
          sentCount += batch.length;
          batch = [];
          batchBytes = 0;
        }
      }

      return { token, count: sentCount };
    } catch (err) {
      chrome.tabs.sendMessage(tabId, { action: 'STAGE_IMAGES_CLEAR', token }).catch(() => {});
      throw err;
    }
  }

  const api = {
    DB_NAME,
    DB_VERSION,
    STORE_NAME,
    genImageId,
    dataUrlToBlob,
    arrayBufferToBase64,
    blobToDataUrl,
    chunkArray,
    putImage,
    putImages,
    getImageById,
    getImagesByIds,
    getThumbsByIds,
    cloneImagesToOwner,
    deleteImageById,
    deleteImagesByOwner,
    deleteOwnersByPrefix,
    migrateLegacyImages,
    stageImagesToTab
  };

  root.MediaStore = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
