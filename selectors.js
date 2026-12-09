/**
 * selectors.js (v3.0)
 * 集中管理 Facebook 繁體中文 / 英文介面選擇器，並支援從 chrome.storage.local 載入遠端更新規則（C3）。
 */
(() => {
  const DEFAULT_SELECTORS = {
    version: '3.3.3',
    updatedAt: '2026-12-09',
    fileInput: [
      'input[type="file"][accept*="image"]',
      'input[type="file"][multiple]',
      'input[type="file"]'
    ],
    groupComposerTriggers: [
      '留個言吧',
      '建立公開貼文',
      '建立貼文',
      '在想些什麼',
      '你在想什麼',
      '寫點什麼',
      '寫些什麼',
      '說點什麼',
      '撰寫貼文',
      '發佈貼文',
      '分享一些想法',
      '分享你的想法',
      '開始討論',
      '展開討論',
      'Write something',
      "What's on your mind",
      'Create a public post',
      'Create post',
      'Start a discussion'
    ],
    buySellDiscussionTabs: [
      '展開討論',
      '開始討論',
      '建立討論',
      '討論',
      '討論區',
      '一般貼文',
      'Start discussion',
      'Start a discussion',
      'Discussion',
      'Discuss'
    ],
    buySellComposerTriggers: [
      '商品拍賣',
      '銷售商品',
      '出售商品',
      '賣東西',
      '刊登商品',
      'Sell something',
      'Sell Something'
    ],
    buySellTypePickerKeywords: [
      '選擇商品類型',
      '上架新商品',
      'Choose listing type',
      'Create new listing'
    ],
    buySellItemTypeLabels: [
      '出售商品',
      '待售商品',
      'Item for sale',
      'Item for Sale'
    ],
    buySellNextButtonLabels: [
      '繼續',
      '下一步',
      'Next',
      'Continue'
    ],
    groupDialogTextbox: [
      'div[role="dialog"] div[role="textbox"][contenteditable="true"]'
    ],
    groupDialogTitleKeywords: [
      '建立貼文',
      '建立公開貼文',
      'Create post',
      'Create a public post'
    ],
    commentTextboxExcludeLabels: [
      '留言',
      '回覆',
      '撰寫公開留言',
      '寫留言',
      '身分留言',
      'comment',
      'reply',
      'write a comment',
      '傳送訊息',
      'message',
      '搜尋',
      'search'
    ],
    composerPhotoButtonLabels: [
      '相片／影片',
      '相片/影片',
      '新增相片／影片',
      '新增相片/影片',
      'Photo/video',
      'Add photos/videos'
    ],
    groupPostButtonLabels: ['發佈', '張貼', 'Post', 'Publish'],
    marketplaceDropdowns: {
      categoryLabel: ['類別', 'Category'],
      categoryDefaultOption: ['其他商品', '其他', 'Miscellaneous'],
      conditionLabel: ['狀況', 'Condition'],
      conditionDefaultOption: ['全新', 'New', '二手－幾乎全新', '二手－狀況良好', 'Used - Like New', 'Used - Good']
    },
    moreDetailsLabels: ['更多詳情', 'More details'],
    marketplaceFieldLabels: {
      title: ['標題', '商品標題', 'Title'],
      price: ['價格', '價格 (每月)', 'Price', '每月租金'],
      description: [
        '說明',
        '商品說明',
        '物件說明',
        '物業說明',
        '房地產說明',
        '出租說明',
        '詳細說明',
        'Description',
        'Property description'
      ],
      location: ['地點', '位置', '出租地點', '物業地址', '地址', 'Location', 'Property address'],
      bedrooms: ['臥房數量', '臥房', '臥室數量', '臥室', '臥室數', '房數', 'Bedrooms', 'Number of bedrooms'],
      bathrooms: ['衛浴數量', '衛浴', '衛浴數', '衛數', 'Bathrooms', 'Number of bathrooms'],
      area: ['坪數', '平方英尺', '面積', '物業平方英尺', 'Square feet', 'Property square feet']
    },
    locationDropdownOptions: [
      'ul[role="listbox"] li[role="option"]',
      'div[role="listbox"] div[role="option"]',
      'ul[role="listbox"] li',
      'div[role="option"]'
    ],
    postMoreButtonLabels: ['可對此貼文採取的動作', 'Actions for this post', '更多選項', 'More options'],
    editPostMenuLabels: ['編輯貼文', 'Edit post', '編輯商品資訊', '編輯商品', 'Edit listing'],
    deletePostMenuLabels: ['刪除貼文', 'Delete post', '刪除商品資訊', '刪除商品', 'Delete listing', '移至垃圾桶', 'Move to trash'],
    confirmDeleteButtonLabels: ['刪除', 'Delete', '刪除商品資訊', 'Delete listing', '確認', 'Confirm', '移至垃圾桶', 'Move'],
    saveEditButtonLabels: ['儲存', 'Save', '更新', 'Update', '儲存變更', 'Save changes', '完成', 'Done'],
    commentBoxLabels: ['留言', '留個言', '撰寫公開留言', 'Write a comment', 'Write a public comment'],
    pendingApprovalKeywords: [
      '您的貼文已送出',
      '等待管理員審核',
      '正在等待審核',
      '待審核',
      '貼文需經過審核',
      'pending approval',
      'submitted for approval',
      'needs admin approval'
    ],
    pinnedPostKeywords: [
      '置頂貼文',
      '已置頂',
      '精選貼文',
      'Pinned post',
      'Featured'
    ],
    anomalyKeywords: [
      '您目前暫時無法使用此功能',
      '暫時受到限制',
      '暫時無法在社團發文',
      '您的帳號已受到限制',
      '暫時禁止',
      '操作過於頻繁',
      '請驗證您的身分',
      '確認您不是機器人',
      '安全性檢查',
      "You're Temporarily Blocked",
      'temporarily restricted',
      'temporarily blocked',
      'suspicious activity',
      'security check'
    ],
    joinedGroupsExcludePaths: [
      '/groups/feed',
      '/groups/discover',
      '/groups/joins',
      '/groups/create',
      '/groups/notifications',
      '/groups/search',
      '/groups/categories',
      '/posts/',
      '/permalink/',
      '/members',
      '/events',
      '/media',
      '/files'
    ],
    groupUnpostableSignals: {
      notJoinedButtons: [
        '加入社團',
        '申請加入社團',
        'Join group',
        'Join Group',
        'Request to join'
      ],
      pendingJoinButtons: [
        '取消申請',
        '已申請加入',
        'Cancel request',
        'Cancel Request'
      ],
      adminOnlyKeywords: [
        '只有管理員可以發文',
        '僅限管理員發文',
        '只有管理員和版主可以發佈貼文',
        '只有管理員可以發佈貼文',
        '管理員已關閉發文功能',
        '已停用成員發文',
        'Only admins can post',
        'Only admins and moderators can post',
        'Admins have turned off posting'
      ],
      pausedOrUnavailableKeywords: [
        '此社團已暫停',
        '社團已暫停',
        '此社團已封存',
        '社團已封存',
        '目前無法查看此內容',
        '你目前無法查看此內容',
        '這個頁面無法使用',
        'This group is paused',
        'Group is paused',
        'This group has been archived',
        "This content isn't available right now",
        "This page isn't available"
      ],
      rulesRequiredKeywords: [
        '回答問題並同意社團規則',
        '請先同意社團規則',
        '同意社團規則才能發文',
        'Agree to the group rules'
      ]
    }
  };

  function mergeSelectors(base, override) {
    if (!override || typeof override !== 'object') return { ...base };
    const merged = { ...base, ...override };
    if (base.marketplaceDropdowns || override.marketplaceDropdowns) {
      merged.marketplaceDropdowns = {
        ...(base.marketplaceDropdowns || {}),
        ...(override.marketplaceDropdowns || {})
      };
    }
    if (base.marketplaceFieldLabels || override.marketplaceFieldLabels) {
      merged.marketplaceFieldLabels = {
        ...(base.marketplaceFieldLabels || {}),
        ...(override.marketplaceFieldLabels || {})
      };
    }
    if (base.groupUnpostableSignals || override.groupUnpostableSignals) {
      merged.groupUnpostableSignals = {
        ...(base.groupUnpostableSignals || {}),
        ...(override.groupUnpostableSignals || {})
      };
    }
    return merged;
  }

  if (typeof window !== 'undefined') {
    window.FB_DEFAULT_SELECTORS = DEFAULT_SELECTORS;
    window.FB_SELECTORS = mergeSelectors(DEFAULT_SELECTORS, null);

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['remoteSelectors'], (res) => {
        if (res && res.remoteSelectors) {
          window.FB_SELECTORS = mergeSelectors(DEFAULT_SELECTORS, res.remoteSelectors);
        }
      });

      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes.remoteSelectors) {
          window.FB_SELECTORS = mergeSelectors(DEFAULT_SELECTORS, changes.remoteSelectors.newValue);
        }
      });
    }
  }
})();
