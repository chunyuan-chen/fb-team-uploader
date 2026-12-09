/**
 * rotation_core.js (v3.0)
 * 輪播排程、多物件交錯分配、臉書風控護欄、7天到期刪舊文與防重複文案純邏輯模組
 * 同時相容 Chrome Manifest V3 Service Worker (importScripts) 與本機 JS 單元測試
 */
(function (root) {
  const SAFETY_PRESETS = {
    steady: {
      id: 'steady',
      label: '🛡️ 穩健全日模式（推薦，對標 EZup 安全節奏）',
      minDelayMin: 25,
      maxDelayMin: 45
    },
    quick: {
      id: 'quick',
      label: '⚡ 輕量快速模式（建議 ≤ 5 個社團）',
      minDelayMin: 3,
      maxDelayMin: 6
    },
    custom: {
      id: 'custom',
      label: '⚙️ 自訂安全間隔（最低 2 分鐘）',
      minDelayMin: 15,
      maxDelayMin: 30
    }
  };

  const DEFAULT_ROTATION_OPTIONS = {
    distributionMode: 'single_round', // single_round | full_matrix
    preset: 'steady',
    minDelayMin: 25,
    maxDelayMin: 45,
    dailyLimit: 12,
    perGroupDailyLimit: 1,
    perGroupCooldownHours: 24,
    activeStartHour: 9,
    activeEndHour: 21,
    activeEndMinute: 30,
    autoDeleteEnabled: true,
    autoDeleteDays: 7,
    autoRepostOnExpire: false,
    autoBumpDays: 0,
    spinText: true,
    rotateCover: true,
    antiDupImage: true,
    autoSubmit: true,
    useAiSpin: false
  };

  const DEFAULT_OPENERS = [
    '✨ 精選好屋推薦 ✨',
    '🏡 屋主誠售・歡迎預約賞屋',
    '🔥 熱門釋出・錯過可惜',
    '🌟 精選物件分享',
    '💎 優質好房推薦',
    '🏠 稀有釋出・實景好屋',
    '📣 在地好案精選推薦',
    '☀️ 採光通風佳・值得一看',
    '🔑 好房不等人・歡迎約看',
    '📍 優質地段精選好案',
    '🎯 首購／換屋族必看推薦',
    '✨ 屋況極佳・誠意推薦',
    '🏡 溫馨好宅釋出分享',
    '🌟 精挑細選好屋上架',
    '💼 專業把關・誠信帶看'
  ];

  const DEFAULT_CLOSERS = [
    '📩 歡迎私訊或加 LINE 預約看屋！',
    '📞 隨時歡迎來電洽詢詳細資料！',
    '🔑 預約賞屋請直接私訊或撥打電話！',
    '💬 有任何問題都歡迎留言或私訊！',
    '🤝 歡迎同行配件，也歡迎買方約看比較！',
    '📅 假日平日皆可預約賞屋，歡迎私訊安排！',
    '✨ 實際屋況比照片更漂亮，歡迎現場感受！',
    '📲 加 LINE 傳更多格局與社區細節給您參考！',
    '🏡 買賣估價、稅費試算都歡迎免費諮詢！',
    '💡 喜歡這間都可以談，出價就幫您努力！',
    '🔍 想找同社區或同預算其他戶別也歡迎詢問！',
    '☕ 歡迎預約到店喝杯咖啡，為您做詳細介紹！'
  ];

  const DIVIDERS = ['━━━━━━━━━━━━━━', '──────────────', '══════════════', '• • • • • • • • • •'];

  function getDayKey(ts = Date.now()) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function normalizeGroupUrl(url) {
    if (!url) return '';
    return String(url).trim().split('?')[0].replace(/\/+$/, '') + '/';
  }

  function sanitizeOptions(raw = {}) {
    const merged = { ...DEFAULT_ROTATION_OPTIONS, ...(raw || {}) };
    const distributionMode = merged.distributionMode === 'full_matrix' ? 'full_matrix' : 'single_round';
    const preset = SAFETY_PRESETS[merged.preset] ? merged.preset : 'steady';

    let minDelayMin = Number(merged.minDelayMin);
    let maxDelayMin = Number(merged.maxDelayMin);

    if (preset === 'steady') {
      minDelayMin = SAFETY_PRESETS.steady.minDelayMin;
      maxDelayMin = SAFETY_PRESETS.steady.maxDelayMin;
    } else if (preset === 'quick') {
      minDelayMin = SAFETY_PRESETS.quick.minDelayMin;
      maxDelayMin = SAFETY_PRESETS.quick.maxDelayMin;
    } else {
      minDelayMin = Math.max(2, Math.min(240, Number.isFinite(minDelayMin) ? minDelayMin : 15));
      maxDelayMin = Math.max(minDelayMin, Math.min(360, Number.isFinite(maxDelayMin) ? maxDelayMin : 30));
    }

    const dailyLimit = Math.max(1, Math.min(50, Number(merged.dailyLimit) || 12));
    const perGroupDailyLimit = Math.max(1, Math.min(5, Number(merged.perGroupDailyLimit) || 1));
    const perGroupCooldownHours = Math.max(6, Math.min(48, Number(merged.perGroupCooldownHours) || 24));
    const activeStartHour = Math.max(0, Math.min(23, Number.isFinite(Number(merged.activeStartHour)) ? Number(merged.activeStartHour) : 9));
    const activeEndHour = Math.max(0, Math.min(23, Number.isFinite(Number(merged.activeEndHour)) ? Number(merged.activeEndHour) : 21));
    const activeEndMinute = (activeStartHour === 0 && activeEndHour === 23 && (!raw || raw.activeEndMinute === undefined))
      ? 59
      : Math.max(0, Math.min(59, Number.isFinite(Number(merged.activeEndMinute)) ? Number(merged.activeEndMinute) : 30));
    const autoDeleteDays = Math.max(1, Math.min(60, Number(merged.autoDeleteDays) || 7));
    const autoBumpDays = Math.max(0, Math.min(30, Number(merged.autoBumpDays) || 0));

    return {
      ...merged,
      distributionMode,
      preset,
      minDelayMin,
      maxDelayMin,
      dailyLimit,
      perGroupDailyLimit,
      perGroupCooldownHours,
      activeStartHour,
      activeEndHour,
      activeEndMinute,
      autoDeleteEnabled: merged.autoDeleteEnabled !== false,
      autoDeleteDays,
      autoRepostOnExpire: Boolean(merged.autoRepostOnExpire),
      autoBumpDays,
      spinText: merged.spinText !== false,
      rotateCover: merged.rotateCover !== false,
      antiDupImage: merged.antiDupImage !== false,
      autoSubmit: Boolean(merged.autoSubmit),
      useAiSpin: Boolean(merged.useAiSpin)
    };
  }

  /**
   * 將指定時間戳對齊至允許運作時段（若落在非運作時段則順延至下一個 activeStartHour:00）
   */
  function alignTimestampToActiveHours(ts, options = {}) {
    const opts = sanitizeOptions(options);
    const d = new Date(ts);
    const mins = d.getHours() * 60 + d.getMinutes();
    const startMins = opts.activeStartHour * 60;
    const endMins = opts.activeEndHour * 60 + opts.activeEndMinute;

    if (startMins <= endMins) {
      if (mins < startMins) {
        const aligned = new Date(ts);
        aligned.setHours(opts.activeStartHour, 0, 0, 0);
        return aligned.getTime();
      }
      if (mins > endMins) {
        const aligned = new Date(ts);
        aligned.setDate(aligned.getDate() + 1);
        aligned.setHours(opts.activeStartHour, 0, 0, 0);
        return aligned.getTime();
      }
      return ts;
    }

    // 跨夜時段（例如 20:00 ~ 06:00），落在 endMins < mins < startMins 之間時對齊今日 startHour
    if (mins > endMins && mins < startMins) {
      const aligned = new Date(ts);
      aligned.setHours(opts.activeStartHour, 0, 0, 0);
      return aligned.getTime();
    }
    return ts;
  }

  /**
   * 檢查單一社團目前是否允許發文（同一社團每日上限 + 冷卻小時數）
   */
  function canPostToGroup(groupUrl, groupPostLog = {}, options = {}, nowMs = Date.now()) {
    const opts = sanitizeOptions(options);
    const key = normalizeGroupUrl(groupUrl);
    const entry = groupPostLog[key];
    if (!entry) return { allowed: true };

    const todayKey = getDayKey(nowMs);
    const todayCount = entry.dayKey === todayKey ? (Number(entry.todayCount) || 0) : 0;
    const cooldownMs = opts.perGroupCooldownHours * 3600 * 1000;
    const cooldownEnd = entry.lastPostedAt ? (entry.lastPostedAt + cooldownMs) : 0;

    if (todayCount >= opts.perGroupDailyLimit) {
      const tomorrow = new Date(nowMs);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(opts.activeStartHour, 0, 0, 0);
      const nextAvailableAt = alignTimestampToActiveHours(Math.max(tomorrow.getTime(), cooldownEnd), opts);
      return {
        allowed: false,
        reason: `今日已在該社團發滿 ${todayCount}/${opts.perGroupDailyLimit} 則`,
        nextAvailableAt
      };
    }

    if (entry.lastPostedAt && nowMs - entry.lastPostedAt < cooldownMs) {
      const remainHours = Math.ceil((cooldownMs - (nowMs - entry.lastPostedAt)) / 3600000);
      const nextAvailableAt = alignTimestampToActiveHours(cooldownEnd, opts);
      return {
        allowed: false,
        reason: `仍在同一社團 ${opts.perGroupCooldownHours} 小時冷卻中（約剩 ${remainHours} 小時）`,
        nextAvailableAt
      };
    }

    return { allowed: true };
  }

  /**
   * 建立多物件交錯輪播任務清單：
   * - single_round（預設）: 單輪交錯，每個合格社團分配 1 篇（P0->G0, P1->G1...），冷卻中社團略過
   * - full_matrix（全展開多輪交叉）: 每間物件交叉發遍全部社團（P × G 篇），依拉丁錯位確保相鄰不重複，
   *   冷卻中社團不丟棄，留待執行階段智慧換位或等待解凍
   */
  function buildInterleavedTasks(properties = [], groups = [], groupPostLog = {}, options = {}, nowMs = Date.now()) {
    const opts = sanitizeOptions(options);
    const validProps = (properties || []).filter((p) => p && (p.fullText || p.parsed?.title));
    const validGroups = (groups || []).filter((g) => g && g.url);

    let eligibleGroups = [];
    const skippedGroups = [];

    if (opts.distributionMode === 'full_matrix') {
      eligibleGroups = validGroups.slice();
    } else {
      for (const g of validGroups) {
        const check = canPostToGroup(g.url, groupPostLog, opts, nowMs);
        if (check.allowed) {
          eligibleGroups.push(g);
        } else {
          skippedGroups.push({ group: g, reason: check.reason });
        }
      }
    }

    if (validProps.length === 0 || eligibleGroups.length === 0) {
      return { tasks: [], propertyMap: {}, skippedGroups };
    }

    const propertyMap = {};
    const resolvedKeys = [];
    for (let i = 0; i < validProps.length; i++) {
      const prop = validProps[i];
      const propKey = prop.id || prop.parsed?.title || String(i);
      resolvedKeys.push(propKey);
      if (!propertyMap[propKey]) {
        const rawImages = Array.isArray(prop.imageRefs)
          ? prop.imageRefs
          : (Array.isArray(prop.images) ? prop.images : []);
        const imageRefs = rawImages.map((img) => ({
          id: img?.id || '',
          name: img?.name || 'image.jpg',
          type: img?.type || 'image/jpeg'
        }));
        propertyMap[propKey] = {
          id: propKey,
          parsed: prop.parsed || {},
          fullText: prop.fullText || '',
          imageRefs,
          imageCount: rawImages.length || Number(prop.imageCount) || 0
        };
      }
    }

    const tasks = [];
    const propCoverCounters = new Map();

    const addTask = (propKey, groupObj, seq) => {
      const propEntry = propertyMap[propKey];
      const countSoFar = propCoverCounters.get(propKey) || 0;
      propCoverCounters.set(propKey, countSoFar + 1);

      const imgLen = propEntry.imageRefs.length || propEntry.imageCount || 0;
      const maxRotate = Math.min(3, Math.max(1, imgLen));
      const coverOffset = opts.rotateCover && imgLen > 1 ? countSoFar % maxRotate : 0;

      tasks.push({
        taskId: `task_${nowMs}_${seq}`,
        propertyId: propKey,
        propertyTitle: propEntry.parsed?.title || '物件',
        group: {
          name: groupObj.name || 'FB 社團',
          url: groupObj.url
        },
        coverOffset,
        status: 'pending'
      });
    };

    if (opts.distributionMode === 'full_matrix') {
      const P = resolvedKeys.length;
      const G = eligibleGroups.length;
      let seq = 0;
      for (let round = 0; round < P; round++) {
        for (let gIdx = 0; gIdx < G; gIdx++) {
          const propIdx = (gIdx + round) % P;
          addTask(resolvedKeys[propIdx], eligibleGroups[gIdx], seq++);
        }
      }
    } else {
      for (let i = 0; i < eligibleGroups.length; i++) {
        const idxInProps = i % resolvedKeys.length;
        addTask(resolvedKeys[idxInProps], eligibleGroups[i], i);
      }
    }

    return { tasks, propertyMap, skippedGroups };
  }

  /**
   * 智慧冷卻調度：從 startIndex 起尋找第一個目前未在冷卻中的 pending 任務。
   * 若全都還在冷卻中，回傳 runnableIndex = -1 與最早可執行時間 earliestAvailableAt。
   */
  function pickNextRunnableTaskIndex(tasks = [], startIndex = 0, groupPostLog = {}, options = {}, nowMs = Date.now()) {
    const opts = sanitizeOptions(options);
    let earliestAvailableAt = Infinity;
    let firstReason = '';

    for (let i = Math.max(0, startIndex); i < tasks.length; i++) {
      const t = tasks[i];
      if (!t || t.status !== 'pending') continue;
      const check = canPostToGroup(t.group?.url, groupPostLog, opts, nowMs);
      if (check.allowed) {
        return { runnableIndex: i, earliestAvailableAt: null, reason: '' };
      }
      if (!firstReason) firstReason = check.reason || '';
      if (check.nextAvailableAt && check.nextAvailableAt < earliestAvailableAt) {
        earliestAvailableAt = check.nextAvailableAt;
      }
    }

    return {
      runnableIndex: -1,
      earliestAvailableAt: Number.isFinite(earliestAvailableAt) ? earliestAvailableAt : (nowMs + 3600 * 1000),
      reason: firstReason || '所有剩餘社團目前都在冷卻中'
    };
  }

  /**
   * 評估目前風控設定是否有偏高風險項目，回傳提醒文字陣列（安全時為空陣列）
   */
  function evaluateRiskWarnings(options = {}) {
    const opts = sanitizeOptions(options);
    const warnings = [];

    if (opts.dailyLimit > 20) {
      warnings.push(`單日上限設為 ${opts.dailyLimit} 篇（偏高）：僅建議資深活躍老帳號使用，新帳／低互動帳號易觸發臉書鎖號。`);
    }
    if (opts.perGroupCooldownHours < 12 || opts.perGroupDailyLimit > 1) {
      warnings.push(`同一社團頻率偏高（每日 ${opts.perGroupDailyLimit} 篇 / 冷卻 ${opts.perGroupCooldownHours} 小時）：請先確認社團版規允許，避免被版主踢出。`);
    }
    if (opts.activeStartHour < 7 || opts.activeEndHour >= 23) {
      warnings.push('提醒：23:00 ～ 07:00（深夜／凌晨）發文較容易觸發臉書機器人異常偵測。');
    }
    if (opts.distributionMode === 'full_matrix' && opts.autoDeleteEnabled && opts.autoDeleteDays < 14) {
      warnings.push(`已選「全展開多輪交叉」且「${opts.autoDeleteDays} 天自動刪文」：多輪跨日數較長，建議將自動刪文天數調至 14～30 天或暫時取消自動刪舊文。`);
    }

    return warnings;
  }

  /**
   * 依任務取得對應物件資料（優先從 propertyMap 查找，相容舊版 task.property）
   */
  function getTaskProperty(rotationState, task) {
    if (!task) return null;
    if (rotationState && rotationState.propertyMap && task.propertyId && rotationState.propertyMap[task.propertyId]) {
      return rotationState.propertyMap[task.propertyId];
    }
    return task.property || null;
  }

  /**
   * 產生專供 UI 儀表板顯示的精簡輪播狀態（絕不含 tasks 與 propertyMap）
   */
  function buildSlimRotationStateForBroadcast(state) {
    if (!state || typeof state !== 'object') return null;
    return {
      runId: state.runId || null,
      status: state.status || 'idle',
      currentIndex: Number(state.currentIndex) || 0,
      total: Number(state.total) || (Array.isArray(state.tasks) ? state.tasks.length : 0),
      nextRunAt: state.nextRunAt || null,
      lastMessage: state.lastMessage || '',
      consecutiveFailures: Number(state.consecutiveFailures) || 0,
      startedAt: state.startedAt || null,
      skippedGroups: Array.isArray(state.skippedGroups) ? state.skippedGroups : [],
      options: state.options || null
    };
  }

  /**
   * 計算下一次排程執行時間戳，內建：
   * 1. 全帳號單日總發文上限檢查 (dailyLimit)
   * 2. 運作時段檢查 (activeStartHour ~ activeEndHour:activeEndMinute)
   * 3. 隨機安全間隔 (minDelayMin ~ maxDelayMin)
   */
  function computeNextRunTimestamp(nowMs, options = {}, dailyStats = {}, randFn = Math.random) {
    const opts = sanitizeOptions(options);
    const todayKey = getDayKey(nowMs);
    const todayCount = dailyStats && dailyStats.dayKey === todayKey ? (Number(dailyStats.count) || 0) : 0;

    const jitterMs = Math.floor(randFn() * 10 * 60 * 1000); // 0~10 分鐘隨機啟動微偏

    // 1. 單日上限已滿 -> 排到明天運作起點
    if (todayCount >= opts.dailyLimit) {
      const tomorrow = new Date(nowMs);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(opts.activeStartHour, 0, 0, 0);
      return {
        nextRunAt: tomorrow.getTime() + jitterMs,
        status: 'waiting_next_day',
        reason: `已達今日安全上限（${todayCount}/${opts.dailyLimit} 篇），自動排至明日 ${String(opts.activeStartHour).padStart(2, '0')}:00 接續`
      };
    }

    const nowDate = new Date(nowMs);
    const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
    const startMinutes = opts.activeStartHour * 60;
    const endMinutes = opts.activeEndHour * 60 + opts.activeEndMinute;

    // 2. 早於運作時段 -> 排到今天起點
    if (startMinutes <= endMinutes) {
      if (nowMinutes < startMinutes) {
        const todayStart = new Date(nowMs);
        todayStart.setHours(opts.activeStartHour, 0, 0, 0);
        return {
          nextRunAt: todayStart.getTime() + jitterMs,
          status: 'waiting_active_hours',
          reason: `目前為非運作時段，將於今日 ${String(opts.activeStartHour).padStart(2, '0')}:00 自動啟動`
        };
      }
      if (nowMinutes > endMinutes) {
        const tomorrow = new Date(nowMs);
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(opts.activeStartHour, 0, 0, 0);
        return {
          nextRunAt: tomorrow.getTime() + jitterMs,
          status: 'waiting_active_hours',
          reason: `已超過今日運作時段（${String(opts.activeEndHour).padStart(2, '0')}:${String(opts.activeEndMinute).padStart(2, '0')}），自動排至明日早上接續`
        };
      }
    }

    // 3. 在運作時段內 -> 計算隨機安全間隔
    const minMs = opts.minDelayMin * 60 * 1000;
    const maxMs = opts.maxDelayMin * 60 * 1000;
    const delayMs = Math.floor(randFn() * (maxMs - minMs + 1)) + minMs;
    const candidateMs = nowMs + delayMs;

    // 若加上間隔後會超過今日運作終點，直接順延到明日早上
    const candDate = new Date(candidateMs);
    const candDayKey = getDayKey(candidateMs);
    const candMinutes = candDate.getHours() * 60 + candDate.getMinutes();
    if (startMinutes <= endMinutes && (candDayKey !== todayKey || candMinutes > endMinutes)) {
      const tomorrow = new Date(nowMs);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(opts.activeStartHour, 0, 0, 0);
      return {
        nextRunAt: tomorrow.getTime() + jitterMs,
        status: 'waiting_active_hours',
        reason: `下次排程將跨過今日截止時間，自動排至明日 ${String(opts.activeStartHour).padStart(2, '0')}:00 接續`
      };
    }

    return {
      nextRunAt: candidateMs,
      status: 'waiting_alarm',
      delayMinutes: Math.round(delayMs / 60000),
      reason: `安全冷卻中，約 ${Math.round(delayMs / 60000)} 分鐘後發下一篇`
    };
  }

  /**
   * 檢查現在是否處於允許自動背景維護的運作時段內
   */
  function isWithinActiveHours(nowMs, options = {}) {
    const opts = sanitizeOptions(options);
    const d = new Date(nowMs);
    const mins = d.getHours() * 60 + d.getMinutes();
    const start = opts.activeStartHour * 60;
    const end = opts.activeEndHour * 60 + opts.activeEndMinute;
    if (start <= end) {
      return mins >= start && mins <= end;
    }
    return mins >= start || mins <= end;
  }

  /**
   * 產生防重複社團貼文文案（支援預設 15/12 句庫 + 使用者自訂句庫）
   */
  function buildVariedPostText(baseText, options = {}, customTemplates = {}, randFn = Math.random) {
    if (!options || options.spinText === false) return baseText || '';

    const openers = Array.isArray(customTemplates?.openers) && customTemplates.openers.length > 0
      ? customTemplates.openers
      : DEFAULT_OPENERS;
    const closers = Array.isArray(customTemplates?.closers) && customTemplates.closers.length > 0
      ? customTemplates.closers
      : DEFAULT_CLOSERS;

    const opener = openers[Math.floor(randFn() * openers.length)];
    const closer = closers[Math.floor(randFn() * closers.length)];
    const div = DIVIDERS[Math.floor(randFn() * DIVIDERS.length)];

    return `${opener}\n\n${baseText || ''}\n\n${div}\n${closer}`;
  }

  function isExactPostUrl(url) {
    if (!url) return false;
    return /\/posts\/|\/permalink\/|multi_permalinks=|\/commerce\/listing\/|\/marketplace\/item\//.test(String(url));
  }

  /**
   * 篩選已到期（預設 7 天）需要自動刪除的社團貼文
   */
  function findDueAutoDeletePosts(publishedProperties = [], nowMs = Date.now()) {
    const due = [];
    for (const prop of publishedProperties || []) {
      if (!prop || prop.autoDeleteEnabled === false) continue;
      for (const post of prop.posts || []) {
        if (post.platform !== 'group') continue;
        if (post.postStatus !== 'active') continue;
        if (!isExactPostUrl(post.url)) continue;
        if (post.expiresAtTs && Number(post.expiresAtTs) <= nowMs) {
          due.push({ prop, post });
        }
      }
    }
    return due;
  }

  /**
   * 篩選達到定期頂文天數的社團貼文
   */
  function findDueAutoBumpPosts(publishedProperties = [], nowMs = Date.now(), autoBumpDays = 0) {
    const days = Number(autoBumpDays) || 0;
    if (days <= 0) return [];
    const intervalMs = days * 24 * 3600 * 1000;
    const due = [];

    for (const prop of publishedProperties || []) {
      if (!prop || prop.status === 'sold') continue;
      for (const post of prop.posts || []) {
        if (post.platform !== 'group') continue;
        if (post.postStatus !== 'active') continue;
        if (!isExactPostUrl(post.url)) continue;
        const lastTouch = Number(post.lastBumpedAtTs || post.postedAtTs || 0);
        if (lastTouch > 0 && nowMs - lastTouch >= intervalMs) {
          due.push({ prop, post });
        }
      }
    }
    return due;
  }

  /**
   * 偵測頁面上是否出現臉書風控 / 驗證 / 暫時禁止發文警告
   */
  function detectAnomalyText(pageText = '', keywords = []) {
    if (!pageText || !Array.isArray(keywords)) return null;
    const lower = String(pageText).toLowerCase();
    for (const kw of keywords) {
      if (!kw) continue;
      if (lower.includes(String(kw).toLowerCase())) {
        return kw;
      }
    }
    return null;
  }

  /**
   * 新增或更新「略過／異常社團紀錄」（依標準化網址去重、累計次數、最新置頂，最多保留 100 筆）
   */
  function upsertGroupIssue(existingList = [], entry = {}, nowMs = Date.now(), maxItems = 100) {
    const list = Array.isArray(existingList) ? existingList.slice() : [];
    const rawUrl = String(entry.groupUrl || '').trim();
    const normUrl = normalizeGroupUrl(rawUrl);
    if (!normUrl) return list;

    const prevIdx = list.findIndex((item) => item && normalizeGroupUrl(item.groupUrl || item.normalizedUrl || '') === normUrl);
    const prev = prevIdx >= 0 ? list[prevIdx] : null;
    if (prevIdx >= 0) {
      list.splice(prevIdx, 1);
    }

    const lastSeenAt = Number(entry.lastSeenAt) || nowMs;
    const updated = {
      id: prev?.id || ('iss_' + lastSeenAt + '_' + Math.random().toString(36).slice(2, 6)),
      groupUrl: rawUrl || prev?.groupUrl || normUrl,
      normalizedUrl: normUrl,
      groupName: String(entry.groupName || prev?.groupName || 'FB 社團').trim(),
      reasonCode: String(entry.reasonCode || 'other'),
      reasonLabel: String(entry.reasonLabel || '無法發文 / 略過'),
      detail: String(entry.detail || ''),
      count: (Number(prev?.count) || 0) + 1,
      lastSeenAt,
      lastSeenStr: entry.lastSeenStr || new Date(lastSeenAt).toLocaleString('zh-TW', { hour12: false })
    };

    list.unshift(updated);
    return list.slice(0, Math.max(1, Number(maxItems) || 100));
  }

  const api = {
    SAFETY_PRESETS,
    DEFAULT_ROTATION_OPTIONS,
    DEFAULT_OPENERS,
    DEFAULT_CLOSERS,
    getDayKey,
    normalizeGroupUrl,
    sanitizeOptions,
    alignTimestampToActiveHours,
    canPostToGroup,
    buildInterleavedTasks,
    pickNextRunnableTaskIndex,
    evaluateRiskWarnings,
    getTaskProperty,
    buildSlimRotationStateForBroadcast,
    computeNextRunTimestamp,
    isWithinActiveHours,
    buildVariedPostText,
    isExactPostUrl,
    findDueAutoDeletePosts,
    findDueAutoBumpPosts,
    detectAnomalyText,
    upsertGroupIssue
  };

  root.RotationCore = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
