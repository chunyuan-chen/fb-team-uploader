/**
 * background.js (v3.0)
 * Manifest V3 Service Worker：
 * 1. A1: chrome.alarms 不斷線排程引擎 + 斷點續傳（關閉側邊欄或重啟 Chrome 仍可接續）
 * 2. A2/A3/A4: 多物件交錯輪播、每日安全額度、運作時段、異常自動煞車、7 天自動刪舊文與定期頂文
 * 3. A5: 內建 15/12 句防重複詞庫 + 選配 Gemini API 改寫
 * 4. B1: 一鍵掃描已加入社團（新掃入預設未勾選，保留既有勾選與儲存）
 * 5. C1/C2/C3: 精準發佈紀錄、賀成交下架一條龍、遠端選擇器規則同步
 */

importScripts('rotation_core.js', 'media_store.js');

const ALARM_ROTATION = 'rotation_step';
const ALARM_MAINT = 'maint_step';
const ALARM_LIFECYCLE = 'periodic_lifecycle_check';

// 預設遠端選擇器網址（推送至 GitHub 後會對應倉庫 raw URL，亦可於名片/設定頁自訂）
const DEFAULT_REMOTE_SELECTORS_URL = 'https://raw.githubusercontent.com/chunyuan-chen/fb-team-uploader/main/selectors.json';

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('SidePanel 設定失敗:', err));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let rotationExecLock = false;
let maintExecLock = false;

function notifyDesktop(id, title, message) {
  if (!chrome.notifications) return;
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title,
    message
  });
}

function ensureLifecycleAlarm() {
  chrome.alarms.get(ALARM_LIFECYCLE, (existing) => {
    if (!existing) {
      chrome.alarms.create(ALARM_LIFECYCLE, { periodInMinutes: 30 });
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureLifecycleAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  ensureLifecycleAlarm();
  await resumeRotationAlarmIfNeeded();
});

ensureLifecycleAlarm();

async function getStorage(keys) {
  return chrome.storage.local.get(keys);
}

async function setStorage(obj) {
  return chrome.storage.local.set(obj);
}

function broadcastMessage(payload) {
  chrome.runtime.sendMessage(payload).catch(() => {});
}

async function waitForTabComplete(tabId, timeoutMs = 22000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function ensureInjected(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { action: 'PING' });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['selectors.js', 'content.js']
    });
    await sleep(300);
  }
}

async function getOrCreateWorkingTab(preferredTabId) {
  if (preferredTabId) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab && tab.id) return tab.id;
    } catch {
      // 原分頁已關閉，重新尋找或建立
    }
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && activeTab.id && activeTab.url && activeTab.url.includes('facebook.com')) {
    return activeTab.id;
  }
  const fbTabs = await chrome.tabs.query({ url: ['https://*.facebook.com/*'] });
  if (fbTabs.length > 0) return fbTabs[0].id;
  const created = await chrome.tabs.create({ url: 'https://www.facebook.com/', active: false });
  await waitForTabComplete(created.id);
  return created.id;
}

// A5: 選配 Gemini API 輕量改寫（失敗即降級為內建詞庫）
async function buildPostTextWithOptionalAI(baseText, options, customTemplates, geminiApiKey) {
  if (!options.spinText) return baseText || '';
  if (options.useAiSpin && geminiApiKey && geminiApiKey.trim()) {
    try {
      const prompt = [
        '你是專業房仲行銷秘書，請在不改動任何價格、坪數、格局、路名位置、物件數據與個人聯絡名片的前提下，',
        '幫以下貼文加上一句自然有溫度的開場白與一句吸引預約看屋的結尾語（僅輸出完整貼文，不要任何解釋）：\n\n',
        baseText
      ].join('');
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiApiKey.trim())}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.8, maxOutputTokens: 1200 }
          })
        }
      );
      if (resp.ok) {
        const data = await resp.json();
        const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText && aiText.length > 20) {
          return aiText;
        }
      }
    } catch (e) {
      console.warn('Gemini AI 微調降級為內建詞庫:', e);
    }
  }
  return RotationCore.buildVariedPostText(baseText, options, customTemplates);
}

// --- 寫入發佈紀錄與更新每日/同社團風控統計 ---
async function recordDailyAndGroupStats(groupUrl, nowMs = Date.now()) {
  const todayKey = RotationCore.getDayKey(nowMs);
  const { dailyStats, groupPostLog } = await getStorage(['dailyStats', 'groupPostLog']);

  const nextDaily = (dailyStats && dailyStats.dayKey === todayKey)
    ? { dayKey: todayKey, count: (Number(dailyStats.count) || 0) + 1 }
    : { dayKey: todayKey, count: 1 };

  const log = groupPostLog || {};
  if (groupUrl) {
    const key = RotationCore.normalizeGroupUrl(groupUrl);
    const prev = log[key];
    const prevTodayCount = prev && prev.dayKey === todayKey ? (Number(prev.todayCount) || 0) : 0;
    log[key] = {
      dayKey: todayKey,
      todayCount: prevTodayCount + 1,
      lastPostedAt: nowMs
    };
  }

  await setStorage({ dailyStats: nextDaily, groupPostLog: log });
  return { dailyStats: nextDaily, groupPostLog: log };
}

async function savePublishedRecord({
  platform,
  title,
  priceWan,
  roadAddress,
  groupName,
  url,
  postStatus = 'active',
  urlUncertain = false,
  autoDeleteEnabled = true,
  autoDeleteDays = 7,
  autoRepostOnExpire = false,
  propertyId = ''
}) {
  const cleanTitle = (title || '未命名物件').trim();
  const data = await getStorage(['publishedProperties']);
  const list = data.publishedProperties || [];

  const nowMs = Date.now();
  const nowStr = new Date(nowMs).toLocaleString('zh-TW', { hour12: false });
  const days = Math.max(1, Number(autoDeleteDays) || 7);
  const expiresAtTs = autoDeleteEnabled ? nowMs + days * 24 * 3600 * 1000 : null;

  let prop = list.find((p) => p.title === cleanTitle);
  if (!prop) {
    prop = {
      id: 'prop_' + nowMs,
      title: cleanTitle,
      priceWan: priceWan || '',
      roadAddress: roadAddress || '',
      status: 'selling',
      createdAtTs: nowMs,
      updatedAt: nowStr,
      autoDeleteEnabled: Boolean(autoDeleteEnabled),
      autoDeleteDays: days,
      autoRepostOnExpire: Boolean(autoRepostOnExpire),
      sourcePropertyId: propertyId || '',
      posts: []
    };
    list.unshift(prop);
  } else {
    if (priceWan) prop.priceWan = priceWan;
    if (roadAddress) prop.roadAddress = roadAddress;
    prop.updatedAt = nowStr;
    prop.autoDeleteEnabled = Boolean(autoDeleteEnabled);
    prop.autoDeleteDays = days;
    prop.autoRepostOnExpire = Boolean(autoRepostOnExpire);
    if (propertyId) prop.sourcePropertyId = propertyId;
  }

  const normalizedUrl = url || 'https://www.facebook.com/';
  const existing = prop.posts.find((item) => item.url === normalizedUrl && item.groupName === groupName && item.postStatus !== 'deleted');
  if (existing) {
    existing.postedAt = nowStr;
    existing.postedAtTs = nowMs;
    existing.expiresAtTs = expiresAtTs;
    existing.postStatus = postStatus;
    existing.urlUncertain = Boolean(urlUncertain);
  } else {
    prop.posts.push({
      id: 'post_' + nowMs + '_' + Math.floor(Math.random() * 1000),
      platform,
      groupName: groupName || (platform === 'marketplace' ? 'FB Marketplace' : 'FB 社團'),
      url: normalizedUrl,
      postedAt: nowStr,
      postedAtTs: nowMs,
      expiresAtTs,
      lastBumpedAtTs: nowMs,
      postStatus, // active | pending | deleted
      urlUncertain: Boolean(urlUncertain)
    });
  }

  await setStorage({ publishedProperties: list });
  broadcastMessage({ type: 'RECORDS_UPDATED' });
}

// --- A1: Alarm 驅動不斷線社團輪播排程 ---
async function updateAndBroadcastRotation(state) {
  await setStorage({ rotationState: state });
  broadcastMessage({
    type: 'ROTATION_STATE',
    state: RotationCore.buildSlimRotationStateForBroadcast(state)
  });
}

async function scheduleNextRotationAlarm(state) {
  const nowMs = Date.now();
  const { dailyStats } = await getStorage(['dailyStats']);
  const plan = RotationCore.computeNextRunTimestamp(nowMs, state.options, dailyStats);

  state.status = plan.status;
  state.nextRunAt = plan.nextRunAt;
  state.lastMessage = plan.reason;
  await updateAndBroadcastRotation(state);

  await chrome.alarms.clear(ALARM_ROTATION);
  chrome.alarms.create(ALARM_ROTATION, { when: Math.max(nowMs + 5000, plan.nextRunAt) });
}

// 記錄略過／異常社團至本機儲存、廣播側邊欄並跳桌面提醒
async function recordGroupIssue({ groupUrl, groupName, reasonCode, reasonLabel, detail }) {
  const { groupIssuesLog } = await getStorage(['groupIssuesLog']);
  const updated = RotationCore.upsertGroupIssue(
    groupIssuesLog || [],
    { groupUrl, groupName, reasonCode, reasonLabel, detail },
    Date.now(),
    100
  );
  await setStorage({ groupIssuesLog: updated });
  broadcastMessage({ type: 'GROUP_ISSUES_UPDATED', issues: updated });
  notifyDesktop(
    'grp_issue_' + Date.now(),
    `⚠️ 已略過社團：${groupName || 'FB 社團'}`,
    `${reasonLabel || '無法發文'}（已記錄於異常社團清單，可隨時點進社團查看原因）`
  );
  return updated;
}

// 略過未發文的社團後，不浪費完整冷卻時間，僅短暫緩衝即接續下一個社團
async function scheduleQuickContinueAfterSkip(state, message, delayMs = 18000) {
  const nowMs = Date.now();
  const { dailyStats } = await getStorage(['dailyStats']);
  const plan = RotationCore.computeNextRunTimestamp(nowMs, state.options, dailyStats);

  if (plan.status === 'waiting_next_day' || plan.status === 'waiting_active_hours') {
    state.status = plan.status;
    state.nextRunAt = plan.nextRunAt;
    state.lastMessage = `${message}（${plan.reason}）`;
    await updateAndBroadcastRotation(state);
    await chrome.alarms.clear(ALARM_ROTATION);
    chrome.alarms.create(ALARM_ROTATION, { when: Math.max(nowMs + 5000, plan.nextRunAt) });
    return;
  }

  const nextAt = nowMs + Math.max(10000, delayMs);
  state.status = 'waiting_alarm';
  state.nextRunAt = nextAt;
  state.lastMessage = message;
  await updateAndBroadcastRotation(state);

  await chrome.alarms.clear(ALARM_ROTATION);
  chrome.alarms.create(ALARM_ROTATION, { when: nextAt });
}

async function resumeRotationAlarmIfNeeded() {
  const { rotationState } = await getStorage(['rotationState']);
  if (!rotationState) return;
  if (['waiting_alarm', 'waiting_active_hours', 'waiting_next_day', 'waiting_cooldown', 'running_step'].includes(rotationState.status)) {
    const alarm = await chrome.alarms.get(ALARM_ROTATION);
    if (!alarm) {
      const targetTime = Math.max(Date.now() + 4000, rotationState.nextRunAt || Date.now() + 4000);
      chrome.alarms.create(ALARM_ROTATION, { when: targetTime });
    }
  }
}

async function executeRotationStep() {
  if (rotationExecLock) return;
  rotationExecLock = true;
  try {
    const { rotationState, dailyStats, groupPostLog, customTemplates, geminiApiKey } = await getStorage([
      'rotationState',
      'dailyStats',
      'groupPostLog',
      'customTemplates',
      'geminiApiKey'
    ]);

    if (!rotationState) return;
    if (['idle', 'paused', 'completed', 'stopped', 'blocked_anomaly', 'waiting_manual'].includes(rotationState.status)) {
      return;
    }

    const idx = rotationState.currentIndex || 0;
    const tasks = rotationState.tasks || [];
    if (idx >= tasks.length) {
      rotationState.status = 'completed';
      rotationState.nextRunAt = null;
      rotationState.lastMessage = `🎉 全部 ${tasks.length} 筆輪播任務已執行完畢！`;
      if (rotationState.runId) {
        await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
      }
      await updateAndBroadcastRotation(rotationState);
      notifyDesktop('rot_done_' + Date.now(), 'FB 一鍵上架助手', rotationState.lastMessage);
      return;
    }

    const nowMs = Date.now();
    const opts = RotationCore.sanitizeOptions(rotationState.options);
    const todayKey = RotationCore.getDayKey(nowMs);
    const todayCount = (dailyStats && dailyStats.dayKey === todayKey) ? (Number(dailyStats.count) || 0) : 0;

    // 若達單日總上限或非運作時段，立即改排明日/運作時段
    if (todayCount >= opts.dailyLimit || !RotationCore.isWithinActiveHours(nowMs, opts)) {
      await scheduleNextRotationAlarm(rotationState);
      return;
    }

    let task = tasks[idx];

    // 檢查同一社團冷卻與單日限制
    if (opts.distributionMode === 'full_matrix') {
      const pick = RotationCore.pickNextRunnableTaskIndex(tasks, idx, groupPostLog || {}, opts, nowMs);
      if (pick.runnableIndex === -1) {
        const wakeAt = Math.max(
          nowMs + 60000,
          (pick.earliestAvailableAt || (nowMs + 3600 * 1000)) + Math.floor(Math.random() * 180000)
        );
        const wakeStr = new Date(wakeAt).toLocaleString('zh-TW', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        });
        rotationState.status = 'waiting_cooldown';
        rotationState.nextRunAt = wakeAt;
        rotationState.lastMessage = `所有剩餘社團目前冷卻中，將於解凍後（約 ${wakeStr}）自動接續執行，一篇不漏。`;
        await updateAndBroadcastRotation(rotationState);
        await chrome.alarms.clear(ALARM_ROTATION);
        chrome.alarms.create(ALARM_ROTATION, { when: wakeAt });
        return;
      }
      if (pick.runnableIndex > idx) {
        const tmp = tasks[idx];
        tasks[idx] = tasks[pick.runnableIndex];
        tasks[pick.runnableIndex] = tmp;
        task = tasks[idx];
      }
    } else {
      const groupCheck = RotationCore.canPostToGroup(task.group.url, groupPostLog || {}, opts, nowMs);
      if (!groupCheck.allowed) {
        task.status = 'skipped';
        task.note = groupCheck.reason;
        rotationState.currentIndex = idx + 1;
        rotationState.lastMessage = `略過「${task.group.name}」：${groupCheck.reason}`;
        await updateAndBroadcastRotation(rotationState);
        if (rotationState.currentIndex < tasks.length) {
          chrome.alarms.create(ALARM_ROTATION, { when: Date.now() + 2000 });
        } else {
          chrome.alarms.create(ALARM_ROTATION, { when: Date.now() + 1000 });
        }
        return;
      }
    }

    const taskProp = RotationCore.getTaskProperty(rotationState, task) || {};
    const taskTitle = taskProp.parsed?.title || task.propertyTitle || '物件';

    rotationState.status = 'running_step';
    rotationState.lastMessage = `🚀 (${idx + 1}/${tasks.length}) 正在前往「${task.group.name}」填入「${taskTitle}」...`;
    await updateAndBroadcastRotation(rotationState);

    const tabId = await getOrCreateWorkingTab(rotationState.targetTabId);
    rotationState.targetTabId = tabId;

    await chrome.tabs.update(tabId, { url: task.group.url });
    await waitForTabComplete(tabId);
    await sleep(3600);

    // 確認在等待載入期間使用者沒有按暫停或中止
    const latestCheck = await getStorage(['rotationState']);
    if (!latestCheck.rotationState || ['paused', 'stopped', 'blocked_anomaly'].includes(latestCheck.rotationState.status)) {
      return;
    }

    const variedText = await buildPostTextWithOptionalAI(
      taskProp.fullText || '',
      opts,
      customTemplates,
      geminiApiKey
    );

    let stagedToken = null;
    try {
      const rawRefs = Array.isArray(taskProp.imageRefs)
        ? taskProp.imageRefs
        : (Array.isArray(taskProp.images) ? taskProp.images : []);
      const imageIds = rawRefs.map((x) => (typeof x === 'string' ? x : x?.id)).filter(Boolean);
      const inlineImages = imageIds.length === 0 ? rawRefs.filter((x) => x && x.dataUrl) : [];

      const runFillAttempt = async () => {
        await ensureInjected(tabId);
        if (imageIds.length > 0) {
          const staged = await MediaStore.stageImagesToTab(tabId, imageIds);
          stagedToken = staged.token;
        }
        const payload = {
          taskId: task.taskId,
          groupName: task.group.name,
          parsed: taskProp.parsed || {},
          fullText: variedText,
          images: inlineImages,
          stagedImageToken: stagedToken,
          autoSubmit: opts.autoSubmit,
          watchManual: !opts.autoSubmit,
          antiDupImage: opts.antiDupImage,
          coverOffset: task.coverOffset || 0
        };
        const attemptRes = await chrome.tabs.sendMessage(tabId, {
          action: 'FILL_GROUP_POST',
          payload
        });
        stagedToken = null;
        return attemptRes;
      };

      let res = await runFillAttempt();

      // 若首次因背景分頁載入慢而找不到發文框，自動重整該社團頁重試 1 次
      if (res && !res.ok && !res.anomaly && !res.skippedUnpostable && res.retryable) {
        rotationState.lastMessage = `🔄 (${idx + 1}/${tasks.length}) 「${task.group.name}」首次未偵測到發文入口，正在重整頁面重試一次...`;
        await updateAndBroadcastRotation(rotationState);

        await chrome.tabs.reload(tabId);
        await waitForTabComplete(tabId);
        await sleep(4500);

        const retryCheck = await getStorage(['rotationState']);
        if (!retryCheck.rotationState || ['paused', 'stopped', 'blocked_anomaly'].includes(retryCheck.rotationState.status)) {
          return;
        }
        res = await runFillAttempt();
      }

      // A4: 異常煞車（帳號遭限制／驗證碼）
      if (res?.anomaly) {
        rotationState.status = 'blocked_anomaly';
        rotationState.nextRunAt = null;
        rotationState.lastMessage = `🛑 安全煞車已啟動：${res.error}`;
        await chrome.alarms.clear(ALARM_ROTATION);
        await updateAndBroadcastRotation(rotationState);
        notifyDesktop('rot_anomaly_' + Date.now(), '⚠️ FB 輪播已自動安全暫停', res.error);
        return;
      }

      // 社團本身不可發文（未加入、審核中、僅限管理員、已暫停、需同意規則）→ 記錄並直接略過，不中斷整批排程
      if (res?.skippedUnpostable) {
        task.status = 'skipped_unpostable';
        task.note = res.error || res.reasonLabel;
        await recordGroupIssue({
          groupUrl: task.group.url,
          groupName: task.group.name,
          reasonCode: res.reasonCode || 'unpostable',
          reasonLabel: res.reasonLabel || '社團無法發文',
          detail: res.error || ''
        });

        rotationState.currentIndex = idx + 1;
        if (rotationState.currentIndex >= tasks.length) {
          rotationState.status = 'completed';
          rotationState.nextRunAt = null;
          rotationState.lastMessage = `🎉 排程已跑完！（最後一個社團「${task.group.name}」因「${res.reasonLabel}」已略過並記錄）`;
          if (rotationState.runId) {
            await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
          }
          await updateAndBroadcastRotation(rotationState);
          notifyDesktop('rot_all_done_' + Date.now(), 'FB 一鍵上架助手', rotationState.lastMessage);
          return;
        }

        await scheduleQuickContinueAfterSkip(
          rotationState,
          `⏭️ (${idx + 1}/${tasks.length}) 「${task.group.name}」已自動略過（${res.reasonLabel}，已寫入異常清單），即將繼續下一社團...`,
          18000
        );
        return;
      }

      if (res?.ok) {
        rotationState.consecutiveFailures = 0;

        if (res.waitingManual) {
          rotationState.status = 'waiting_manual';
          rotationState.nextRunAt = null;
          rotationState.lastMessage = `✋ (${idx + 1}/${tasks.length}) 已填入「${task.group.name}」，等待您檢查並按下「發佈」...`;
          await updateAndBroadcastRotation(rotationState);
          return;
        }

        // 全自動成功送出
        task.status = 'done';
        await recordDailyAndGroupStats(task.group.url, Date.now());
        await savePublishedRecord({
          platform: 'group',
          title: taskProp.parsed?.title,
          priceWan: taskProp.parsed?.priceWan || (taskProp.parsed?.price ? String(Math.round(Number(taskProp.parsed.price) / 10000)) : ''),
          roadAddress: taskProp.parsed?.roadAddress || taskProp.parsed?.location || '',
          groupName: task.group.name,
          url: res.postUrl || task.group.url,
          postStatus: res.postStatus || 'active',
          urlUncertain: Boolean(res.urlUncertain),
          autoDeleteEnabled: opts.autoDeleteEnabled,
          autoDeleteDays: opts.autoDeleteDays,
          autoRepostOnExpire: opts.autoRepostOnExpire,
          propertyId: taskProp.id || task.propertyId
        });

        rotationState.currentIndex = idx + 1;
        if (rotationState.currentIndex >= tasks.length) {
          rotationState.status = 'completed';
          rotationState.nextRunAt = null;
          rotationState.lastMessage = `🎉 全部 ${tasks.length} 個社團已發佈完成並歸檔！`;
          if (rotationState.runId) {
            await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
          }
          await updateAndBroadcastRotation(rotationState);
          notifyDesktop('rot_all_done_' + Date.now(), 'FB 一鍵上架助手', rotationState.lastMessage);
          return;
        }

        await scheduleNextRotationAlarm(rotationState);
      } else {
        const errObj = new Error(res?.error || '未知錯誤');
        errObj.reasonCode = res?.reasonCode || 'other';
        errObj.reasonLabel = res?.reasonLabel || '發文失敗／逾時';
        throw errObj;
      }
    } catch (err) {
      if (stagedToken) {
        chrome.tabs.sendMessage(tabId, { action: 'STAGE_IMAGES_CLEAR', token: stagedToken }).catch(() => {});
      }
      rotationState.consecutiveFailures = (rotationState.consecutiveFailures || 0) + 1;
      task.status = 'failed';
      task.note = err.message;

      await recordGroupIssue({
        groupUrl: task.group.url,
        groupName: task.group.name,
        reasonCode: err.reasonCode || 'other',
        reasonLabel: err.reasonLabel || '發文失敗／逾時',
        detail: err.message
      });

      if (rotationState.consecutiveFailures >= 3) {
        rotationState.status = 'blocked_anomaly';
        rotationState.nextRunAt = null;
        rotationState.lastMessage = `🛑 連續失敗 ${rotationState.consecutiveFailures} 次已自動暫停保護帳號（最後社團：「${task.group.name}」— ${err.message}；詳細清單已記錄於下方「略過／異常社團紀錄」）`;
        await chrome.alarms.clear(ALARM_ROTATION);
        await updateAndBroadcastRotation(rotationState);
        notifyDesktop('rot_fail_stop_' + Date.now(), '⚠️ FB 輪播已自動暫停', rotationState.lastMessage);
        return;
      }

      rotationState.currentIndex = idx + 1;
      const skipMsg = `⚠️ (${idx + 1}/${tasks.length}) 「${task.group.name}」已略過並記錄：${err.message}`;
      if (rotationState.currentIndex >= tasks.length) {
        rotationState.status = 'completed';
        rotationState.nextRunAt = null;
        rotationState.lastMessage = skipMsg;
        if (rotationState.runId) {
          await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
        }
        await updateAndBroadcastRotation(rotationState);
      } else {
        await scheduleQuickContinueAfterSkip(rotationState, skipMsg, 25000);
      }
    }
  } finally {
    rotationExecLock = false;
  }
}

async function handleManualPostCompleted({ taskId, postUrl, postStatus, urlUncertain, anomaly, error }) {
  const { rotationState } = await getStorage(['rotationState']);
  if (!rotationState || rotationState.status !== 'waiting_manual') return;

  if (anomaly) {
    rotationState.status = 'blocked_anomaly';
    rotationState.nextRunAt = null;
    rotationState.lastMessage = `🛑 安全煞車已啟動：${error}`;
    await updateAndBroadcastRotation(rotationState);
    notifyDesktop('rot_man_anom_' + Date.now(), '⚠️ FB 輪播已自動暫停', error);
    return;
  }

  const idx = rotationState.currentIndex || 0;
  const tasks = rotationState.tasks || [];
  const task = tasks[idx];
  if (!task || (taskId && task.taskId !== taskId)) return;

  const taskProp = RotationCore.getTaskProperty(rotationState, task) || {};
  const opts = RotationCore.sanitizeOptions(rotationState.options);
  task.status = 'done';
  await recordDailyAndGroupStats(task.group.url, Date.now());
  await savePublishedRecord({
    platform: 'group',
    title: taskProp.parsed?.title,
    priceWan: taskProp.parsed?.priceWan || (taskProp.parsed?.price ? String(Math.round(Number(taskProp.parsed.price) / 10000)) : ''),
    roadAddress: taskProp.parsed?.roadAddress || taskProp.parsed?.location || '',
    groupName: task.group.name,
    url: postUrl || task.group.url,
    postStatus: postStatus || 'active',
    urlUncertain: Boolean(urlUncertain),
    autoDeleteEnabled: opts.autoDeleteEnabled,
    autoDeleteDays: opts.autoDeleteDays,
    autoRepostOnExpire: opts.autoRepostOnExpire,
    propertyId: taskProp.id || task.propertyId
  });

  rotationState.currentIndex = idx + 1;
  if (rotationState.currentIndex >= tasks.length) {
    rotationState.status = 'completed';
    rotationState.nextRunAt = null;
    rotationState.lastMessage = `🎉 全部 ${tasks.length} 筆手動確認輪播已處理完畢！`;
    if (rotationState.runId) {
      await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
    }
    await updateAndBroadcastRotation(rotationState);
    return;
  }
  await scheduleNextRotationAlarm(rotationState);
}

// --- 批量維護與 7 天到期自動刪舊文／定期頂文 ---
async function updateMaintStateAndBroadcast(state) {
  await setStorage({ maintState: state });
  broadcastMessage({
    type: 'MAINT_STATUS',
    state: {
      running: state.running,
      message: state.lastMessage
    }
  });
}

async function startMaintenanceQueue({ propId, mode, actionPayload = {}, customTasks = null }) {
  const { maintState: existing } = await getStorage(['maintState']);
  if (existing && existing.running) {
    broadcastMessage({
      type: 'MAINT_STATUS',
      state: { running: true, message: '⚠️ 目前已有另一項批量維護正在執行中，請稍候完成或先中止。' }
    });
    return;
  }

  let tasks = [];
  if (Array.isArray(customTasks) && customTasks.length > 0) {
    tasks = customTasks;
  } else {
    const { publishedProperties } = await getStorage(['publishedProperties']);
    const list = publishedProperties || [];
    const prop = list.find((p) => p.id === propId);
    if (!prop) {
      broadcastMessage({ type: 'MAINT_STATUS', state: { running: false, message: '❌ 找不到該物件紀錄' } });
      return;
    }
    const targetPosts = (prop.posts || []).filter((p) => p.platform === 'group' && p.postStatus !== 'deleted');
    if (targetPosts.length === 0) {
      broadcastMessage({ type: 'MAINT_STATUS', state: { running: false, message: '⚠️ 此物件目前沒有可執行的社團貼文紀錄' } });
      return;
    }

    for (const post of targetPosts) {
      if (mode === 'sold_pipeline') {
        if (actionPayload.commentText) {
          tasks.push({ propId: prop.id, postId: post.id, groupName: post.groupName, url: post.url, op: 'comment', payload: { commentText: actionPayload.commentText } });
        }
        tasks.push({ propId: prop.id, postId: post.id, groupName: post.groupName, url: post.url, op: 'delete', payload: {} });
      } else {
        tasks.push({ propId: prop.id, postId: post.id, groupName: post.groupName, url: post.url, op: mode, payload: actionPayload });
      }
    }
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const maintState = {
    running: true,
    stopped: false,
    mode,
    propId: propId || null,
    actionPayload,
    tasks,
    currentIndex: 0,
    successCount: 0,
    targetTabId: activeTab?.id || null,
    lastMessage: `⏳ 準備執行共 ${tasks.length} 步批量維護作業...`
  };
  await updateMaintStateAndBroadcast(maintState);
  chrome.alarms.create(ALARM_MAINT, { when: Date.now() + 800 });
}

async function executeMaintenanceStep() {
  if (maintExecLock) return;
  maintExecLock = true;
  try {
    const { maintState, publishedProperties } = await getStorage(['maintState', 'publishedProperties']);
    if (!maintState || !maintState.running || maintState.stopped) return;

    const list = publishedProperties || [];
    const idx = maintState.currentIndex || 0;
    const tasks = maintState.tasks || [];

    if (idx >= tasks.length) {
      maintState.running = false;
      if (maintState.propId) {
        const prop = list.find((p) => p.id === maintState.propId);
        if (prop) {
          if (maintState.mode === 'edit' && maintState.actionPayload?.newPriceWan) {
            prop.priceWan = maintState.actionPayload.newPriceWan;
          }
          if (maintState.actionPayload?.markSold || maintState.mode === 'sold_pipeline') {
            prop.status = 'sold';
          }
          prop.updatedAt = new Date().toLocaleString('zh-TW', { hour12: false });
          await setStorage({ publishedProperties: list });
          broadcastMessage({ type: 'RECORDS_UPDATED' });
        }
      }

      if (maintState.mode === 'sold_pipeline') {
        await chrome.tabs.create({ url: 'https://www.facebook.com/marketplace/you/selling' });
        maintState.lastMessage = `🎉 賀成交下架一條龍完成（共完成 ${maintState.successCount}/${tasks.length} 步），已為您開啟 Marketplace 後台標示已售出！`;
      } else {
        maintState.lastMessage = `🎉 批量作業完成！共成功處理 ${maintState.successCount} / ${tasks.length} 步。`;
      }

      await updateMaintStateAndBroadcast(maintState);
      return;
    }

    const task = tasks[idx];
    await updateMaintStateAndBroadcast({
      ...maintState,
      lastMessage: `⏳ (${idx + 1}/${tasks.length}) 正在前往「${task.groupName}」執行 ${task.op === 'delete' ? '刪文' : task.op === 'edit' ? '改價' : '留言'}...`
    });

    const tabId = await getOrCreateWorkingTab(maintState.targetTabId);
    maintState.targetTabId = tabId;
    await chrome.tabs.update(tabId, { url: task.url });
    await waitForTabComplete(tabId);
    await sleep(3200);

    const checkStopped = await getStorage(['maintState']);
    if (!checkStopped.maintState || checkStopped.maintState.stopped) return;

    try {
      await ensureInjected(tabId);
      const msgAction = task.op === 'edit' ? 'EDIT_POST' : task.op === 'comment' ? 'COMMENT_POST' : 'DELETE_POST';
      const res = await chrome.tabs.sendMessage(tabId, {
        action: msgAction,
        payload: task.payload || {}
      });

      if (res?.anomaly) {
        maintState.running = false;
        maintState.stopped = true;
        maintState.lastMessage = `🛑 偵測到臉書風控提示，已中止維護作業：${res.error}`;
        await updateMaintStateAndBroadcast(maintState);
        notifyDesktop('maint_anom_' + Date.now(), '⚠️ FB 維護作業已安全暫停', res.error);
        return;
      }

      if (res?.ok) {
        maintState.successCount = (maintState.successCount || 0) + 1;
        const prop = list.find((p) => p.id === task.propId);
        const post = prop?.posts?.find((p) => p.id === task.postId);
        if (post) {
          if (task.op === 'delete') post.postStatus = 'deleted';
          if (task.op === 'comment') post.lastBumpedAtTs = Date.now();
          await setStorage({ publishedProperties: list });
          broadcastMessage({ type: 'RECORDS_UPDATED' });
        }
        maintState.lastMessage = `✅ (${idx + 1}/${tasks.length}) 「${task.groupName}」完成`;
      } else {
        maintState.lastMessage = `⚠️ (${idx + 1}/${tasks.length}) 「${task.groupName}」略過：${res?.error || '無法操作'}`;
      }
    } catch (err) {
      maintState.lastMessage = `⚠️ (${idx + 1}/${tasks.length}) 「${task.groupName}」略過：${err.message}`;
    }

    maintState.currentIndex = idx + 1;
    if (maintState.currentIndex >= tasks.length) {
      await updateMaintStateAndBroadcast(maintState);
      chrome.alarms.create(ALARM_MAINT, { when: Date.now() + 1200 });
    } else {
      const waitSec = Math.floor(Math.random() * 11) + 12; // 12~22 秒隨機安全間隔
      maintState.lastMessage = `${maintState.lastMessage}（安全間隔 ${waitSec} 秒後繼續）`;
      await updateMaintStateAndBroadcast(maintState);
      chrome.alarms.create(ALARM_MAINT, { when: Date.now() + waitSec * 1000 });
    }
  } finally {
    maintExecLock = false;
  }
}

// 定期檢查：7 天到期自動刪舊文 + 定期頂文（僅在無輪播/維護佔用且在運作時段內執行）
async function runPeriodicLifecycleCheck(force = false) {
  const { rotationState, maintState, publishedProperties, rotationSettings, propertyLibrary } = await getStorage([
    'rotationState',
    'maintState',
    'publishedProperties',
    'rotationSettings',
    'propertyLibrary'
  ]);

  if (maintState && maintState.running) return { triggered: false, reason: '維護作業進行中' };
  const rotBusy = rotationState && ['running_step', 'waiting_manual'].includes(rotationState.status);
  if (rotBusy) return { triggered: false, reason: '輪播正在操作分頁' };

  const opts = RotationCore.sanitizeOptions(rotationSettings || {});
  const nowMs = Date.now();
  if (!force && !RotationCore.isWithinActiveHours(nowMs, opts)) {
    return { triggered: false, reason: '非運作時段' };
  }

  const dueDeletes = RotationCore.findDueAutoDeletePosts(publishedProperties || [], nowMs);
  if (dueDeletes.length > 0) {
    const tasks = dueDeletes.slice(0, 10).map(({ prop, post }) => ({
      propId: prop.id,
      postId: post.id,
      groupName: post.groupName,
      url: post.url,
      op: 'delete',
      payload: {}
    }));

    await startMaintenanceQueue({
      mode: 'auto_expire_delete',
      customTasks: tasks,
      actionPayload: {}
    });

    // 若勾選到期後自動換首圖重發，從物件庫找回原資料並排入輪播
    const repostQueue = [];
    for (const { prop, post } of dueDeletes.slice(0, 10)) {
      if (!prop.autoRepostOnExpire) continue;
      const libItem = (propertyLibrary || []).find((x) => x.id === prop.sourcePropertyId || x.parsed?.title === prop.title);
      if (libItem) {
        repostQueue.push({ property: libItem, group: { name: post.groupName, url: post.url.replace(/\/posts\/.*|\/permalink\/.*/, '/') } });
      }
    }
    if (repostQueue.length > 0 && (!rotationState || ['idle', 'completed', 'stopped'].includes(rotationState.status))) {
      notifyDesktop('auto_del_' + nowMs, '🧹 7 天到期舊文自動清理', `已自動啟動清理 ${tasks.length} 篇到期社團貼文。`);
    }

    return { triggered: true, mode: 'auto_expire_delete', count: tasks.length };
  }

  if (opts.autoBumpDays > 0) {
    const dueBumps = RotationCore.findDueAutoBumpPosts(publishedProperties || [], nowMs, opts.autoBumpDays);
    if (dueBumps.length > 0) {
      const tasks = dueBumps.slice(0, 6).map(({ prop, post }) => ({
        propId: prop.id,
        postId: post.id,
        groupName: post.groupName,
        url: post.url,
        op: 'comment',
        payload: {
          commentText: `✨【精選好屋推薦】目前仍熱銷開放預約賞屋中！${prop.priceWan ? `開價 ${Number(prop.priceWan).toLocaleString()} 萬，` : ''}歡迎私訊或來電約看！`
        }
      }));
      await startMaintenanceQueue({
        mode: 'auto_bump',
        customTasks: tasks,
        actionPayload: {}
      });
      return { triggered: true, mode: 'auto_bump', count: tasks.length };
    }
  }

  return { triggered: false, reason: '目前沒有到期需要清理或頂文的貼文' };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_ROTATION) {
    executeRotationStep();
  } else if (alarm.name === ALARM_MAINT) {
    executeMaintenanceStep();
  } else if (alarm.name === ALARM_LIFECYCLE) {
    runPeriodicLifecycleCheck(false);
  }
});

// --- B1: 一鍵掃描已加入的 FB 社團 ---
async function runScanJoinedGroups() {
  const joinsUrl = 'https://www.facebook.com/groups/joins/';
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let tabId = activeTab?.id;

  if (tabId) {
    await chrome.tabs.update(tabId, { url: joinsUrl });
  } else {
    const created = await chrome.tabs.create({ url: joinsUrl });
    tabId = created.id;
  }

  await waitForTabComplete(tabId);
  await sleep(3200);
  await ensureInjected(tabId);

  const res = await chrome.tabs.sendMessage(tabId, { action: 'SCAN_JOINED_GROUPS' });
  if (!res?.ok) {
    throw new Error(res?.error || '掃描失敗，請確認目前已登入 Facebook');
  }

  const scanned = res.groups || [];
  const { savedGroups } = await getStorage(['savedGroups']);
  const existing = Array.isArray(savedGroups) ? savedGroups : [];
  const existingMap = new Map(existing.map((g) => [RotationCore.normalizeGroupUrl(g.url), g]));

  let addedCount = 0;
  for (const g of scanned) {
    const normUrl = RotationCore.normalizeGroupUrl(g.url);
    if (!existingMap.has(normUrl)) {
      existingMap.set(normUrl, {
        name: g.name,
        url: normUrl,
        checked: false, // B1 要求：掃描後由夥伴自己勾選要發的社團，預設不打勾
        tag: ''
      });
      addedCount++;
    } else {
      const old = existingMap.get(normUrl);
      if (g.name && !old.name) old.name = g.name;
    }
  }

  const mergedList = Array.from(existingMap.values());
  await setStorage({ savedGroups: mergedList });
  broadcastMessage({ type: 'GROUPS_UPDATED', count: mergedList.length, addedCount });
  return { ok: true, total: mergedList.length, addedCount, scannedCount: scanned.length };
}

// --- C3: 遠端更新臉書選擇器規則 ---
async function syncRemoteSelectors(customUrl) {
  const url = (customUrl || DEFAULT_REMOTE_SELECTORS_URL).trim();
  const resp = await fetch(url, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}：無法讀取遠端規則檔`);
  }
  const json = await resp.json();
  if (!json || !Array.isArray(json.fileInput) || !Array.isArray(json.groupComposerTriggers) || !json.marketplaceFieldLabels) {
    throw new Error('規則檔格式驗證失敗，已維持本機預設規則');
  }

  const meta = {
    url,
    version: json.version || 'remote',
    updatedAt: json.updatedAt || '',
    syncedAt: new Date().toLocaleString('zh-TW', { hour12: false })
  };

  await setStorage({
    remoteSelectors: json,
    remoteSelectorsMeta: meta,
    remoteSelectorsUrl: url
  });
  return { ok: true, meta };
}

// --- Message Router ---
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'RECORD_PUBLISHED_ITEM') {
    getStorage(['rotationSettings']).then(({ rotationSettings }) => {
      const opts = RotationCore.sanitizeOptions(rotationSettings || {});
      return savePublishedRecord({
        ...request.record,
        autoDeleteEnabled: opts.autoDeleteEnabled,
        autoDeleteDays: opts.autoDeleteDays,
        autoRepostOnExpire: opts.autoRepostOnExpire
      });
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (request.type === 'MANUAL_POST_DONE') {
    handleManualPostCompleted(request).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (request.action === 'START_ROTATION') {
    (async () => {
      const { rotationState: cur, groupPostLog } = await getStorage(['rotationState', 'groupPostLog']);
      if (cur && ['running_step', 'waiting_alarm', 'waiting_manual', 'waiting_cooldown'].includes(cur.status)) {
        return { ok: false, error: '目前已有輪播排程正在進行中，請先暫停或中止' };
      }

      const opts = RotationCore.sanitizeOptions(request.options || {});
      const runId = 'rot_' + Date.now();
      await MediaStore.deleteOwnersByPrefix('rot_', [runId]).catch(() => {});

      // 為輪播建立獨立 IndexedDB 圖片快照，後續編輯草稿或刪除物件庫不影響排程
      const snapshotProps = [];
      for (const p of request.properties || []) {
        if (!p) continue;
        const rawRefs = Array.isArray(p.imageRefs)
          ? p.imageRefs
          : (Array.isArray(p.images) ? p.images : []);
        const hasLegacyDataUrl = rawRefs.some((img) => img && img.dataUrl && !img.id);
        let clonedRefs = [];
        if (hasLegacyDataUrl) {
          clonedRefs = await MediaStore.migrateLegacyImages(rawRefs, runId);
        } else {
          const ids = rawRefs.map((img) => (typeof img === 'string' ? img : img?.id)).filter(Boolean);
          clonedRefs = ids.length > 0 ? await MediaStore.cloneImagesToOwner(ids, runId) : [];
        }
        snapshotProps.push({
          id: p.id,
          parsed: p.parsed || {},
          fullText: p.fullText || '',
          imageRefs: clonedRefs
        });
      }

      const { tasks, propertyMap, skippedGroups } = RotationCore.buildInterleavedTasks(
        snapshotProps,
        request.groups || [],
        groupPostLog || {},
        opts,
        Date.now()
      );

      if (tasks.length === 0) {
        await MediaStore.deleteImagesByOwner(runId).catch(() => {});
        return {
          ok: false,
          error: skippedGroups.length > 0
            ? `勾選的 ${skippedGroups.length} 個社團目前都在冷卻中或已達今日上限（${skippedGroups[0].reason}）`
            : '沒有可執行的物件或社團'
        };
      }

      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const newState = {
        runId,
        status: 'waiting_alarm',
        propertyMap,
        tasks,
        skippedGroups: skippedGroups.map((s) => ({ name: s.group.name, reason: s.reason })),
        currentIndex: 0,
        total: tasks.length,
        options: opts,
        targetTabId: activeTab?.id || null,
        nextRunAt: Date.now() + 1500,
        consecutiveFailures: 0,
        startedAt: Date.now(),
        lastMessage: `🚀 已建立 ${tasks.length} 筆輪播排程${skippedGroups.length ? `（已自動略過 ${skippedGroups.length} 個冷卻中社團）` : ''}，即將開始...`
      };

      await updateAndBroadcastRotation(newState);
      await chrome.alarms.clear(ALARM_ROTATION);
      chrome.alarms.create(ALARM_ROTATION, { when: Date.now() + 1500 });
      return { ok: true, state: RotationCore.buildSlimRotationStateForBroadcast(newState) };
    })().then(sendResponse).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (request.action === 'PAUSE_ROTATION') {
    (async () => {
      const { rotationState } = await getStorage(['rotationState']);
      if (!rotationState) return { ok: false };
      if (rotationState.status === 'paused') {
        rotationState.status = 'waiting_alarm';
        rotationState.lastMessage = '▶️ 已恢復排程，即將接續執行下一間社團...';
        await updateAndBroadcastRotation(rotationState);
        chrome.alarms.create(ALARM_ROTATION, { when: Date.now() + 2000 });
      } else {
        await chrome.alarms.clear(ALARM_ROTATION);
        rotationState.status = 'paused';
        rotationState.nextRunAt = null;
        rotationState.lastMessage = '⏸️ 排程已暫停（進度已保存，隨時可點繼續）';
        await updateAndBroadcastRotation(rotationState);
      }
      return { ok: true, state: rotationState };
    })().then(sendResponse);
    return true;
  }

  if (request.action === 'STOP_ROTATION') {
    (async () => {
      await chrome.alarms.clear(ALARM_ROTATION);
      const { rotationState } = await getStorage(['rotationState']);
      if (rotationState) {
        if (rotationState.runId) {
          await MediaStore.deleteImagesByOwner(rotationState.runId).catch(() => {});
        }
        rotationState.status = 'stopped';
        rotationState.nextRunAt = null;
        rotationState.lastMessage = '🛑 已中止社團輪播排程。';
        await updateAndBroadcastRotation(rotationState);
      }
      return { ok: true };
    })().then(sendResponse);
    return true;
  }

  if (request.action === 'CONFIRM_MANUAL_NEXT') {
    (async () => {
      const { rotationState } = await getStorage(['rotationState']);
      if (!rotationState || rotationState.status !== 'waiting_manual') return { ok: false };
      const idx = rotationState.currentIndex || 0;
      const task = rotationState.tasks?.[idx];
      await handleManualPostCompleted({
        taskId: task?.taskId,
        postUrl: task?.group?.url,
        postStatus: 'active',
        urlUncertain: true
      });
      return { ok: true };
    })().then(sendResponse);
    return true;
  }

  if (request.action === 'GET_ROTATION_STATE') {
    getStorage(['rotationState', 'dailyStats', 'maintState']).then((res) => sendResponse({
      ok: true,
      ...res,
      rotationState: RotationCore.buildSlimRotationStateForBroadcast(res.rotationState)
    }));
    return true;
  }

  if (request.action === 'START_SCAN_GROUPS') {
    runScanJoinedGroups()
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (request.action === 'START_MAINT_QUEUE') {
    startMaintenanceQueue(request)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (request.action === 'STOP_MAINT_QUEUE') {
    (async () => {
      await chrome.alarms.clear(ALARM_MAINT);
      const { maintState } = await getStorage(['maintState']);
      if (maintState) {
        maintState.running = false;
        maintState.stopped = true;
        maintState.lastMessage = '🛑 已中止批量維護作業。';
        await updateMaintStateAndBroadcast(maintState);
      }
      return { ok: true };
    })().then(sendResponse);
    return true;
  }

  if (request.action === 'RUN_LIFECYCLE_CHECK_NOW') {
    runPeriodicLifecycleCheck(true)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (request.action === 'SYNC_REMOTE_SELECTORS') {
    syncRemoteSelectors(request.url)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
});
