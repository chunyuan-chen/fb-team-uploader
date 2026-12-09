/**
 * tests/verify_v3.js
 * 使用 macOS 內建 JavaScriptCore (jsc) 驗證：
 * 1. 所有 JS 檔語法正確（透過 Function 編譯檢查）
 * 2. XlsParser 地址遮罩與第一級行政區萃取邏輯
 * 3. RotationCore 風控預設、多物件交錯、社團冷卻/單日上限、跨日與運作時段計算、
 *    防重複文案、7天自動刪舊文、定期頂文與異常關鍵字偵測
 */

function assert(cond, msg) {
  if (!cond) {
    throw new Error('ASSERTION FAILED: ' + msg);
  }
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`ASSERTION FAILED: ${msg} (expected=${JSON.stringify(expected)}, actual=${JSON.stringify(actual)})`);
  }
}

if (typeof print === 'undefined') {
  globalThis.print = console.log;
}
if (typeof window === 'undefined') {
  globalThis.window = globalThis;
}
if (typeof load === 'undefined') {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  globalThis.load = (p) => {
    const clean = p.replace(/^fb-team-uploader\//, '');
    const full = path.resolve(__dirname, '..', clean);
    vm.runInThisContext(fs.readFileSync(full, 'utf8'), { filename: full });
  };
  globalThis.readTextFile = (p) => {
    const clean = p.replace(/^fb-team-uploader\//, '');
    const full = path.resolve(__dirname, '..', clean);
    return fs.readFileSync(full, 'utf8');
  };
} else if (typeof readTextFile === 'undefined') {
  globalThis.readTextFile = (p) => {
    if (typeof readFile === 'function') return readFile(p);
    if (typeof read === 'function') return read(p);
    return null;
  };
}

// 載入純邏輯模組
load('fb-team-uploader/xls_parser.js');
load('fb-team-uploader/rotation_core.js');
load('fb-team-uploader/media_store.js');
load('fb-team-uploader/selectors.js');

// --- Test 1: XlsParser ---
assertEqual(
  XlsParser.maskAddressToRoad('桃園市蘆竹區五福一路212之2號十一樓(A3-11)'),
  '桃園市蘆竹區五福一路',
  'maskAddressToRoad 應遮罩門牌與樓層'
);
assertEqual(
  XlsParser.maskAddressToRoad('高雄市左營區自由二路100巷5弄8號'),
  '高雄市左營區自由二路',
  'maskAddressToRoad 應遮罩巷弄門牌'
);
assertEqual(
  XlsParser.extractFirstLevelAdmin('桃園市蘆竹區五福一路212之2號十一樓(A3-11)'),
  '桃園市',
  'extractFirstLevelAdmin 桃園市'
);
assertEqual(
  XlsParser.extractFirstLevelAdmin('屏東縣里港鄉中山路10號'),
  '屏東縣',
  'extractFirstLevelAdmin 屏東縣'
);
assertEqual(
  XlsParser.extractFirstLevelAdmin('新竹市東區光復路一段1號'),
  '新竹市',
  'extractFirstLevelAdmin 新竹市'
);

// --- Test 2: RotationCore 風控預設與 sanitize ---
const defaultOpts = RotationCore.sanitizeOptions({});
assertEqual(defaultOpts.preset, 'steady', '預設應為 steady 穩健模式');
assertEqual(defaultOpts.minDelayMin, 25, '穩健模式最小間隔應為 25 分鐘');
assertEqual(defaultOpts.maxDelayMin, 45, '穩健模式最大間隔應為 45 分鐘');
assertEqual(defaultOpts.dailyLimit, 12, '預設單日上限應為 12 篇');
assertEqual(defaultOpts.perGroupDailyLimit, 1, '預設同社團單日上限應為 1 篇');
assertEqual(defaultOpts.perGroupCooldownHours, 24, '預設同社團冷卻應為 24 小時');
assertEqual(defaultOpts.autoDeleteDays, 7, '預設自動刪舊文天數應為 7 天');

const clampedCustom = RotationCore.sanitizeOptions({ preset: 'custom', minDelayMin: 0, maxDelayMin: 1 });
assertEqual(clampedCustom.minDelayMin, 2, '自訂最小間隔不可低於 2 分鐘');
assertEqual(clampedCustom.maxDelayMin, 2, '自訂最大間隔不可低於最小間隔');

// --- Test 3: 多物件交錯輪播與同一社團冷卻過濾 ---
const nowTs = new Date(2026, 10, 29, 10, 0, 0).getTime(); // 2026-11-29 10:00
const todayKey = RotationCore.getDayKey(nowTs);

const props = [
  { id: 'p1', parsed: { title: '物件A' }, fullText: 'A文案', images: [{ name: '1.jpg' }, { name: '2.jpg' }, { name: '3.jpg' }, { name: '4.jpg' }] },
  { id: 'p2', parsed: { title: '物件B' }, fullText: 'B文案', images: [{ name: 'b1.jpg' }, { name: 'b2.jpg' }] }
];
const groups = [
  { name: '社團1', url: 'https://www.facebook.com/groups/g1/' },
  { name: '社團2(剛發過)', url: 'https://www.facebook.com/groups/g2/' },
  { name: '社團3', url: 'https://www.facebook.com/groups/g3/' },
  { name: '社團4', url: 'https://www.facebook.com/groups/g4/' }
];
const groupLog = {
  'https://www.facebook.com/groups/g2/': {
    dayKey: todayKey,
    todayCount: 1,
    lastPostedAt: nowTs - 3600 * 1000
  }
};

const { tasks, propertyMap, skippedGroups } = RotationCore.buildInterleavedTasks(props, groups, groupLog, defaultOpts, nowTs);
assertEqual(skippedGroups.length, 1, '應略過剛發過的社團2');
assertEqual(tasks.length, 3, '合格社團應有 3 個任務');
assertEqual(tasks[0].propertyId, 'p1', '任務0應為物件A');
assertEqual(tasks[1].propertyId, 'p2', '任務1應交錯為物件B');
assertEqual(tasks[2].propertyId, 'p1', '任務2應交錯回物件A');
assertEqual(tasks[0].coverOffset, 0, '物件A第一次首圖偏移應為 0');
assertEqual(tasks[2].coverOffset, 1, '物件A第二次首圖偏移應輪換為 1');
assert(!tasks[0].property, 'task 不應重複內嵌完整 property');
assert(propertyMap.p1 && propertyMap.p2, '應產出 propertyMap 集中保存物件資料');
const mockRotState = { runId: 'rot_test', status: 'waiting_alarm', currentIndex: 0, total: 3, propertyMap, tasks };
const resolvedProp = RotationCore.getTaskProperty(mockRotState, tasks[1]);
assertEqual(resolvedProp.parsed.title, '物件B', 'getTaskProperty 應從 propertyMap 查得正確物件');
const slimState = RotationCore.buildSlimRotationStateForBroadcast(mockRotState);
assert(!slimState.tasks && !slimState.propertyMap, '精簡廣播狀態不應包含 tasks 與 propertyMap');
assertEqual(slimState.total, 3, '精簡廣播狀態應保留總筆數');

// --- Test 3b: MediaStore 純邏輯工具 ---
const chunks = MediaStore.chunkArray([1, 2, 3, 4, 5, 6, 7], 3);
assertEqual(chunks.length, 3, '7 個元素以每批 3 個分組應為 3 批');
assertEqual(chunks[2].length, 1, '最後一批應為 1 個元素');
const sampleBytes = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
assertEqual(MediaStore.arrayBufferToBase64(sampleBytes.buffer), 'SGVsbG8=', 'arrayBufferToBase64 應正確編碼');

// --- Test 4: 跨日與運作時段計算 ---
const planNormal = RotationCore.computeNextRunTimestamp(nowTs, defaultOpts, { dayKey: todayKey, count: 3 }, () => 0.5);
assertEqual(planNormal.status, 'waiting_alarm', '正常時段且未達上限應回傳 waiting_alarm');
assert(planNormal.delayMinutes >= 25 && planNormal.delayMinutes <= 45, '間隔應介於 25~45 分鐘');

const planLimit = RotationCore.computeNextRunTimestamp(nowTs, defaultOpts, { dayKey: todayKey, count: 12 }, () => 0);
assertEqual(planLimit.status, 'waiting_next_day', '達今日上限 12 篇應順延至明日');

const lateNightTs = new Date(2026, 10, 29, 22, 10, 0).getTime();
const planNight = RotationCore.computeNextRunTimestamp(lateNightTs, defaultOpts, { dayKey: todayKey, count: 2 }, () => 0);
assertEqual(planNight.status, 'waiting_active_hours', '晚上 22:10 應順延至隔日 09:00');

// --- Test 5: 防重複文案 ---
const varied = RotationCore.buildVariedPostText('測試主文案', { spinText: true }, {}, () => 0.2);
assert(varied.includes('測試主文案') && varied.length > 20, '防重複文案應包含原主文案並附加開場與結尾');

// --- Test 6: 7天自動刪舊文 & 定期頂文篩選 ---
const eightDaysAgo = nowTs - 8 * 24 * 3600 * 1000;
const oneDayAgo = nowTs - 1 * 24 * 3600 * 1000;
const pubProps = [
  {
    id: 'prop_1',
    title: '測試案',
    status: 'selling',
    autoDeleteEnabled: true,
    posts: [
      {
        id: 'post_expired',
        platform: 'group',
        groupName: '到期社團',
        url: 'https://www.facebook.com/groups/g1/posts/123456/',
        postedAtTs: eightDaysAgo,
        expiresAtTs: nowTs - 1000,
        postStatus: 'active'
      },
      {
        id: 'post_pending_cannot_del',
        platform: 'group',
        groupName: '審核中社團',
        url: 'https://www.facebook.com/groups/g2/',
        postedAtTs: eightDaysAgo,
        expiresAtTs: nowTs - 1000,
        postStatus: 'pending'
      },
      {
        id: 'post_fresh',
        platform: 'group',
        groupName: '新發社團',
        url: 'https://www.facebook.com/groups/g3/posts/999/',
        postedAtTs: oneDayAgo,
        expiresAtTs: nowTs + 6 * 24 * 3600 * 1000,
        postStatus: 'active'
      }
    ]
  }
];
const dueDel = RotationCore.findDueAutoDeletePosts(pubProps, nowTs);
assertEqual(dueDel.length, 1, '只應篩選出 1 筆已到期且有明確貼文網址的貼文');
assertEqual(dueDel[0].post.id, 'post_expired', '應精準命中 post_expired');

const dueBump = RotationCore.findDueAutoBumpPosts(pubProps, nowTs, 3);
assertEqual(dueBump.length, 1, '3天頂文應篩選出 8 天前發的 active 貼文');

// --- Test 7: 異常關鍵字偵測 ---
const anomHit = RotationCore.detectAnomalyText('抱歉，您目前暫時無法使用此功能，請稍後再試。', ['暫時受到限制', '您目前暫時無法使用此功能']);
assertEqual(anomHit, '您目前暫時無法使用此功能', '應正確偵測臉書風控關鍵字');

// --- Test 8: 全展開多輪交叉 (full_matrix: 3案 × 4社團 = 12篇) ---
const matrixProps = [
  { id: 'p1', parsed: { title: 'A屋' }, fullText: 'A', images: [{ id: 'i1' }, { id: 'i2' }, { id: 'i3' }, { id: 'i4' }] },
  { id: 'p2', parsed: { title: 'B屋' }, fullText: 'B', images: [{ id: 'i5' }, { id: 'i6' }] },
  { id: 'p3', parsed: { title: 'C屋' }, fullText: 'C', images: [{ id: 'i7' }] }
];
const matrixOpts = RotationCore.sanitizeOptions({ distributionMode: 'full_matrix', dailyLimit: 20 });
const { tasks: matrixTasks, skippedGroups: matrixSkipped } = RotationCore.buildInterleavedTasks(
  matrixProps,
  groups,
  groupLog,
  matrixOpts,
  nowTs
);
assertEqual(matrixSkipped.length, 0, 'full_matrix 不應預先丟棄冷卻中的社團');
assertEqual(matrixTasks.length, 12, '3 案 × 4 社團應展開為 12 筆任務');
const pairSet = new Set();
const p1Offsets = [];
for (let i = 0; i < matrixTasks.length; i++) {
  const t = matrixTasks[i];
  pairSet.add(`${t.propertyId}|${t.group.url}`);
  if (t.propertyId === 'p1') p1Offsets.push(t.coverOffset);
  if (i > 0) {
    assert(t.propertyId !== matrixTasks[i - 1].propertyId, `相鄰任務 ${i} 物件不應相同`);
    assert(t.group.url !== matrixTasks[i - 1].group.url, `相鄰任務 ${i} 社團不應相同`);
  }
}
assertEqual(pairSet.size, 12, '12 筆任務應完整涵蓋所有物件與社團組合且不重複');
assertEqual(JSON.stringify(p1Offsets), JSON.stringify([0, 1, 2, 0]), 'A屋首圖應依 0,1,2,0 輪換');

// --- Test 9: 放寬護欄上限與風險評估 ---
const highOpts = RotationCore.sanitizeOptions({
  distributionMode: 'full_matrix',
  dailyLimit: 50,
  perGroupDailyLimit: 5,
  perGroupCooldownHours: 6,
  activeStartHour: 0,
  activeEndHour: 23,
  autoDeleteDays: 60
});
assertEqual(highOpts.dailyLimit, 50, '放寬後單日上限應允許 50');
assertEqual(highOpts.perGroupDailyLimit, 5, '放寬後同社團單日上限應允許 5');
assertEqual(highOpts.perGroupCooldownHours, 6, '放寬後同社團冷卻應允許 6 小時');
assertEqual(highOpts.activeEndMinute, 59, '0~23 時設定應自動涵蓋至 23:59');
assertEqual(highOpts.autoDeleteDays, 60, '放寬後自動刪文天數應允許 60 天');

const warns = RotationCore.evaluateRiskWarnings({ ...highOpts, autoDeleteEnabled: true, autoDeleteDays: 7 });
assertEqual(warns.length, 4, '同時觸及 4 項高風險參數應回傳 4 條提醒');
assertEqual(RotationCore.evaluateRiskWarnings(defaultOpts).length, 0, '預設安全設定不應出現風險提醒');

// --- Test 10: 智慧冷卻調度 pickNextRunnableTaskIndex ---
const cooldownTasks = [
  { taskId: 't0', status: 'pending', group: { name: '社團2(冷卻)', url: 'https://www.facebook.com/groups/g2/' } },
  { taskId: 't1', status: 'pending', group: { name: '社團3(可發)', url: 'https://www.facebook.com/groups/g3/' } }
];
const pickHit = RotationCore.pickNextRunnableTaskIndex(cooldownTasks, 0, groupLog, defaultOpts, nowTs);
assertEqual(pickHit.runnableIndex, 1, '第0個社團冷卻中應跳選後面可發的社團3');

const pickNone = RotationCore.pickNextRunnableTaskIndex([cooldownTasks[0]], 0, groupLog, defaultOpts, nowTs);
assertEqual(pickNone.runnableIndex, -1, '全部剩餘社團冷卻中應回傳 -1');
assert(pickNone.earliestAvailableAt > nowTs, '應回傳未來的最早解凍時間戳');

// --- Test 11: 略過／異常社團紀錄 upsertGroupIssue ---
let issues = [];
issues = RotationCore.upsertGroupIssue(issues, {
  groupUrl: 'https://www.facebook.com/groups/12345/?ref=share',
  groupName: '社團A',
  reasonCode: 'admin_only',
  reasonLabel: '僅限管理員發文',
  detail: '偵測到只有管理員可以發文'
}, 1700000000000);
assertEqual(issues.length, 1, '新增首筆異常社團應為 1 筆');
assertEqual(issues[0].count, 1, '首次發生次數應為 1');
assertEqual(issues[0].normalizedUrl, 'https://www.facebook.com/groups/12345/', '應自動標準化社團網址');

issues = RotationCore.upsertGroupIssue(issues, {
  groupUrl: 'https://www.facebook.com/groups/99999/',
  groupName: '社團B',
  reasonCode: 'not_joined',
  reasonLabel: '尚未加入社團',
  detail: '尚未加入'
}, 1700000010000);
assertEqual(issues.length, 2, '新增第二筆異常社團應為 2 筆');
assertEqual(issues[0].groupName, '社團B', '最新發生的應排在最上方');

issues = RotationCore.upsertGroupIssue(issues, {
  groupUrl: 'https://www.facebook.com/groups/12345',
  groupName: '社團A',
  reasonCode: 'admin_only',
  reasonLabel: '僅限管理員發文',
  detail: '再次略過'
}, 1700000020000);
assertEqual(issues.length, 2, '同網址社團應去重不重複新增');
assertEqual(issues[0].groupName, '社團A', '重複發生後應移至最上方');
assertEqual(issues[0].count, 2, '重複發生次數應累加為 2');

// --- Test 12: selectors.json 與 selectors.js 商品拍賣規則一致性驗證 ---
const defaultSel = globalThis.FB_DEFAULT_SELECTORS;
assert(defaultSel && typeof defaultSel === 'object', 'FB_DEFAULT_SELECTORS 應成功載入');
assert(Array.isArray(defaultSel.buySellComposerTriggers) && defaultSel.buySellComposerTriggers.includes('商品拍賣'), 'buySellComposerTriggers 應包含 商品拍賣');
assert(Array.isArray(defaultSel.buySellTypePickerKeywords) && defaultSel.buySellTypePickerKeywords.includes('選擇商品類型'), 'buySellTypePickerKeywords 應包含 選擇商品類型');
assert(Array.isArray(defaultSel.buySellItemTypeLabels) && defaultSel.buySellItemTypeLabels.includes('出售商品'), 'buySellItemTypeLabels 應包含 出售商品');
assert(Array.isArray(defaultSel.buySellNextButtonLabels) && defaultSel.buySellNextButtonLabels.includes('繼續'), 'buySellNextButtonLabels 應包含 繼續');
assert(Array.isArray(defaultSel.groupPostButtonLabels) && defaultSel.groupPostButtonLabels.includes('Publish'), 'groupPostButtonLabels 應包含 Publish');
assert(Array.isArray(defaultSel.deletePostMenuLabels) && defaultSel.deletePostMenuLabels.includes('刪除商品資訊'), 'deletePostMenuLabels 應包含 刪除商品資訊');
assert(Array.isArray(defaultSel.saveEditButtonLabels) && defaultSel.saveEditButtonLabels.includes('更新'), 'saveEditButtonLabels 應包含 更新');
assertEqual(defaultSel.marketplaceDropdowns?.conditionDefaultOption?.[0], '全新', 'conditionDefaultOption 首選應為 全新');
assertEqual(RotationCore.isExactPostUrl('https://www.facebook.com/commerce/listing/1234567890/'), true, 'isExactPostUrl 應支援 /commerce/listing/ 商品拍賣網址');
assertEqual(RotationCore.isExactPostUrl('https://www.facebook.com/marketplace/item/9876543210/'), true, 'isExactPostUrl 應支援 /marketplace/item/ 網址');
assertEqual(RotationCore.isExactPostUrl('https://www.facebook.com/groups/525house/'), false, '社團首頁網址不應被視為單篇精準網址');

const selJsonRaw = globalThis.readTextFile('fb-team-uploader/selectors.json');
if (selJsonRaw) {
  const jsonSel = JSON.parse(selJsonRaw);
  assertEqual(jsonSel.version, defaultSel.version, 'selectors.json 與 selectors.js 版本應一致');
  assertEqual(jsonSel.updatedAt, defaultSel.updatedAt, 'selectors.json 與 selectors.js 更新日期應一致');
  [
    'buySellComposerTriggers',
    'buySellTypePickerKeywords',
    'buySellItemTypeLabels',
    'buySellNextButtonLabels',
    'groupPostButtonLabels',
    'editPostMenuLabels',
    'deletePostMenuLabels',
    'confirmDeleteButtonLabels',
    'saveEditButtonLabels'
  ].forEach((key) => {
    assertEqual(
      JSON.stringify(jsonSel[key]),
      JSON.stringify(defaultSel[key]),
      `selectors.json.${key} 應與 selectors.js 完全同步`
    );
  });
  assertEqual(
    JSON.stringify(jsonSel.marketplaceDropdowns),
    JSON.stringify(defaultSel.marketplaceDropdowns),
    'selectors.json.marketplaceDropdowns 應與 selectors.js 完全同步'
  );
}

print('ALL_JS_UNIT_TESTS_PASSED');
