// ============================================================
// 치지직 생방송 감시 서비스 워커
// - 등록된 스트리머 생방송 상태 주기적 확인
// - 방송 시작 시 알림 + 자동 탭 열기
// - 서버 과부하 방지: 60초 간격, 요청 간 2초 딜레이, 지수 백오프
// ============================================================

const CHZZK_API_BASE = "https://api.chzzk.naver.com";
const POLLING_ALARM_NAME = "chzzk-poll";
const DEFAULT_POLL_INTERVAL_SEC = 60;
const REQUEST_DELAY_MS = 2000;
const MAX_BACKOFF_SEC = 600; // 최대 10분

// 스트리머별 이전 상태 캐시  { channelId: { wasLive: bool, backoff: number } }
let stateCache = {};

// 스트리머별 열린 탭 추적  { channelId: { streamTabId, timerTabId } }
let openedTabs = {};

// 방송 종료 후 10분 대기 타이머  { channelId: timeoutId }
let offlineTimers = {};

const OFFLINE_GRACE_PERIOD_MS = 10 * 60 * 1000; // 10분

// ── 초기화 ──────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["streamers", "settings"], (data) => {
    if (!data.streamers) {
      chrome.storage.local.set({ streamers: [] });
    }
    if (!data.settings) {
      chrome.storage.local.set({
        settings: {
          pollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,
          notificationEnabled: true,
          autoOpenStream: true,
          autoOpenTimer: true,
          darkMode: false,
          tagPresets: ["웃김", "명장면", "사건", "감동", "중요"],
          customAlarmSounds: []
        }
      });
    }
    startPolling();
  });
});

chrome.runtime.onStartup.addListener(() => {
  startPolling();
});

// ── 알람 기반 폴링 ─────────────────────────────────────────
function startPolling() {
  chrome.storage.local.get(["settings"], (data) => {
    const interval = data.settings?.pollIntervalSec || DEFAULT_POLL_INTERVAL_SEC;
    // chrome.alarms는 최소 1분 간격
    const periodMin = Math.max(1, Math.round(interval / 60));
    chrome.alarms.create(POLLING_ALARM_NAME, {
      delayInMinutes: 0.1,    // 첫 실행은 6초 후
      periodInMinutes: periodMin
    });
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLLING_ALARM_NAME) {
    checkAllStreamers();
  }
});

// ── 전체 스트리머 확인 (순차 + 딜레이) ─────────────────────
async function checkAllStreamers() {
  const data = await getStorage(["streamers", "settings"]);
  const streamers = data.streamers || [];
  const settings = data.settings || {};

  if (streamers.length === 0) return;

  for (let i = 0; i < streamers.length; i++) {
    const streamer = streamers[i];
    try {
      await checkStreamer(streamer, settings);
    } catch (err) {
      console.warn(`[chzzk-monitor] ${streamer.channelId} 확인 실패:`, err.message);
    }

    // 마지막 스트리머가 아니면 딜레이
    if (i < streamers.length - 1) {
      await delay(REQUEST_DELAY_MS);
    }
  }
}

// ── 개별 스트리머 확인 ─────────────────────────────────────
async function checkStreamer(streamer, settings) {
  const { channelId } = streamer;

  if (!stateCache[channelId]) {
    stateCache[channelId] = { wasLive: false, backoff: 0 };
  }

  const cache = stateCache[channelId];

  // 지수 백오프 중이면 스킵
  if (cache.backoff > 0) {
    cache.backoff--;
    return;
  }

  let liveData;
  try {
    liveData = await fetchLiveStatus(channelId);
  } catch (err) {
    // 요청 실패 시 지수 백오프 적용
    cache.backoff = Math.min(
      (cache.backoff || 1) * 2,
      Math.floor(MAX_BACKOFF_SEC / (DEFAULT_POLL_INTERVAL_SEC || 60))
    );
    throw err;
  }

  // 백오프 리셋 (성공)
  cache.backoff = 0;

  const isLive = liveData?.status === "OPEN";
  const wasLive = cache.wasLive;

  if (isLive && !wasLive) {
    // 오프라인 → 온라인 전환 감지!
    console.log(`[chzzk-monitor] ${streamer.name || channelId} 방송 시작 감지!`);

    // 10분 대기 타이머가 있으면 취소 (리방으로 간주)
    if (offlineTimers[channelId]) {
      clearTimeout(offlineTimers[channelId]);
      delete offlineTimers[channelId];
      console.log(`[chzzk-monitor] ${streamer.name || channelId} 리방 감지 - 종료 타이머 취소`);
    }

    // ON 상태인 스트리머만 자동 열기
    if (streamer.autoOpen !== false) {
      onStreamStarted(streamer, liveData, settings);
    }
  } else if (!isLive && wasLive) {
    // 온라인 → 오프라인 전환 감지! 10분 대기 시작
    console.log(`[chzzk-monitor] ${streamer.name || channelId} 방송 종료 감지 - 10분 대기 시작`);
    startOfflineGracePeriod(channelId);
  }

  cache.wasLive = isLive;

  // 스트리머 목록에 현재 상태 저장
  await updateStreamerStatus(channelId, isLive, liveData);
}

// ── 치지직 API 호출 ────────────────────────────────────────
async function fetchLiveStatus(channelId) {
  const url = `${CHZZK_API_BASE}/polling/v2/channels/${channelId}/live-status`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "ChzzkLiveMonitor/1.0"
    }
  });

  if (resp.status === 429) {
    throw new Error("Rate limited (429)");
  }
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }

  const json = await resp.json();
  return json.content || null;
}

// ── 채널 정보 가져오기 (스트리머 등록 시 사용) ──────────────
async function fetchChannelInfo(channelId) {
  const url = `${CHZZK_API_BASE}/service/v1/channels/${channelId}`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "ChzzkLiveMonitor/1.0"
    }
  });

  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const json = await resp.json();
  return json.content || null;
}

// ── 방송 시작 이벤트 처리 ──────────────────────────────────
async function onStreamStarted(streamer, liveData, settings) {
  const streamerName = streamer.name || streamer.channelId;
  const channelId = streamer.channelId;
  const liveTitle = liveData?.liveTitle || "방송 중";
  const openDate = liveData?.openDate || null;

  // 1) 데스크톱 알림
  if (settings.notificationEnabled !== false) {
    chrome.notifications.create(`live-${channelId}`, {
      type: "basic",
      iconUrl: streamer.profileImageUrl || "icons/icon128.png",
      title: `${streamerName} 방송 시작!`,
      message: liveTitle,
      priority: 2
    });
  }

  // 2) 치지직 방송 탭 열기 (이미 열려있으면 스킵)
  if (settings.autoOpenStream !== false) {
    const existingStreamTab = await findExistingTab(channelId, "stream");
    if (!existingStreamTab) {
      const tab = await chrome.tabs.create({
        url: `https://chzzk.naver.com/live/${channelId}`,
        active: true
      });
      if (!openedTabs[channelId]) openedTabs[channelId] = {};
      openedTabs[channelId].streamTabId = tab.id;
    }
  }

  // 4) 편집점 타이머 탭 열기 (이미 열려있으면 스킵)
  if (settings.autoOpenTimer !== false) {
    const existingTimerTab = await findExistingTab(channelId, "timer");
    if (!existingTimerTab) {
      const timerUrl = chrome.runtime.getURL("timer.html") +
        `?channelId=${encodeURIComponent(channelId)}` +
        `&name=${encodeURIComponent(streamerName)}` +
        `&title=${encodeURIComponent(liveTitle)}` +
        `&openDate=${encodeURIComponent(openDate || "")}`;
      const tab = await chrome.tabs.create({
        url: timerUrl,
        active: false
      });
      if (!openedTabs[channelId]) openedTabs[channelId] = {};
      openedTabs[channelId].timerTabId = tab.id;
    }
  }
}

// ── 기존 탭 찾기 (중복 방지) ──────────────────────────────
async function findExistingTab(channelId, type) {
  const tracked = openedTabs[channelId];

  if (type === "stream") {
    // 추적 중인 탭이 있으면 아직 존재하는지 확인
    if (tracked?.streamTabId) {
      try {
        const tab = await chrome.tabs.get(tracked.streamTabId);
        if (tab) return tab;
      } catch (e) { /* 탭이 닫혔음 */ }
    }
    // URL 패턴으로도 검색
    const tabs = await chrome.tabs.query({ url: `https://chzzk.naver.com/live/${channelId}*` });
    if (tabs.length > 0) {
      if (!openedTabs[channelId]) openedTabs[channelId] = {};
      openedTabs[channelId].streamTabId = tabs[0].id;
      return tabs[0];
    }
  }

  if (type === "timer") {
    if (tracked?.timerTabId) {
      try {
        const tab = await chrome.tabs.get(tracked.timerTabId);
        if (tab) return tab;
      } catch (e) { /* 탭이 닫혔음 */ }
    }
    // 확장 프로그램 타이머 URL로 검색
    const timerUrlBase = chrome.runtime.getURL("timer.html");
    const tabs = await chrome.tabs.query({ url: `${timerUrlBase}*` });
    const match = tabs.find(t => t.url && t.url.includes(`channelId=${encodeURIComponent(channelId)}`));
    if (match) {
      if (!openedTabs[channelId]) openedTabs[channelId] = {};
      openedTabs[channelId].timerTabId = match.id;
      return match;
    }
  }

  return null;
}

// ── 방송 종료 10분 대기 → 자동 저장 ──────────────────────
function startOfflineGracePeriod(channelId) {
  // 이미 대기 중이면 리셋
  if (offlineTimers[channelId]) {
    clearTimeout(offlineTimers[channelId]);
  }

  offlineTimers[channelId] = setTimeout(async () => {
    delete offlineTimers[channelId];

    // 10분 지남 → 타이머 탭에 자동 저장 메시지 전송
    console.log(`[chzzk-monitor] ${channelId} 방송 종료 확정 - 자동 저장 요청`);

    const timerTab = await findExistingTab(channelId, "timer");
    if (timerTab) {
      try {
        chrome.tabs.sendMessage(timerTab.id, { type: "AUTO_SAVE_AND_FINISH" });
      } catch (e) {
        console.warn("[chzzk-monitor] 자동 저장 메시지 전송 실패:", e.message);
      }
    }

    // 탭 추적 정보 정리 (다음 방송 때 새로 열리도록)
    delete openedTabs[channelId];
  }, OFFLINE_GRACE_PERIOD_MS);
}

// ── 탭 닫힘 감지 → ON이면 자동 재열기 ────────────────────
chrome.tabs.onRemoved.addListener(async (tabId) => {
  for (const channelId in openedTabs) {
    const tracked = openedTabs[channelId];
    const closedStream = tracked.streamTabId === tabId;
    const closedTimer = tracked.timerTabId === tabId;

    if (!closedStream && !closedTimer) continue;

    // 닫힌 탭 ID 제거
    if (closedStream) tracked.streamTabId = null;
    if (closedTimer) tracked.timerTabId = null;

    // ON 상태이고 방송 중이면 자동 재열기
    const data = await getStorage(["streamers", "settings"]);
    const streamer = (data.streamers || []).find(s => s.channelId === channelId);
    const settings = data.settings || {};

    if (streamer && streamer.autoOpen !== false && streamer.isLive) {
      if (closedStream && settings.autoOpenStream !== false) {
        const tab = await chrome.tabs.create({
          url: `https://chzzk.naver.com/live/${channelId}`,
          active: true
        });
        tracked.streamTabId = tab.id;
        console.log(`[chzzk-monitor] ${streamer.name} 방송 탭 자동 재열기`);
      }

      if (closedTimer && settings.autoOpenTimer !== false) {
        const timerUrl = chrome.runtime.getURL("timer.html") +
          `?channelId=${encodeURIComponent(channelId)}` +
          `&name=${encodeURIComponent(streamer.name || channelId)}` +
          `&title=${encodeURIComponent(streamer.liveTitle || "")}` +
          `&openDate=${encodeURIComponent(streamer.openDate || "")}`;
        const tab = await chrome.tabs.create({
          url: timerUrl,
          active: false
        });
        tracked.timerTabId = tab.id;
        console.log(`[chzzk-monitor] ${streamer.name} 타이머 탭 자동 재열기`);
      }
    } else {
      // OFF이거나 방송 종료 → 정리
      if (!tracked.streamTabId && !tracked.timerTabId) {
        delete openedTabs[channelId];
      }
    }
  }
});

// ── 스트리머 상태 업데이트 (storage) ───────────────────────
async function updateStreamerStatus(channelId, isLive, liveData) {
  const data = await getStorage(["streamers"]);
  const streamers = data.streamers || [];
  const idx = streamers.findIndex(s => s.channelId === channelId);

  if (idx !== -1) {
    streamers[idx].isLive = isLive;
    streamers[idx].liveTitle = liveData?.liveTitle || "";
    streamers[idx].openDate = liveData?.openDate || null;
    streamers[idx].lastChecked = Date.now();
    await setStorage({ streamers });
  }
}

// ── 메시지 리스너 (popup ↔ background 통신) ───────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "ADD_STREAMER") {
    handleAddStreamer(msg.channelId).then(sendResponse);
    return true; // 비동기 응답
  }

  if (msg.type === "REMOVE_STREAMER") {
    handleRemoveStreamer(msg.channelId).then(sendResponse);
    return true;
  }

  if (msg.type === "FORCE_CHECK") {
    checkAllStreamers().then(() => sendResponse({ success: true }));
    return true;
  }

  if (msg.type === "UPDATE_SETTINGS") {
    chrome.storage.local.set({ settings: msg.settings }, () => {
      startPolling(); // 폴링 간격 변경 반영
      sendResponse({ success: true });
    });
    return true;
  }

  if (msg.type === "TOGGLE_AUTO_OPEN") {
    handleToggleAutoOpen(msg.channelId).then(sendResponse);
    return true;
  }

  if (msg.type === "GET_LIVE_STATUS") {
    fetchLiveStatus(msg.channelId).then(data => {
      sendResponse({ success: true, data });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }
});

// ── 스트리머 추가 처리 ─────────────────────────────────────
async function handleAddStreamer(channelId) {
  try {
    // 채널 정보 가져오기
    const channelInfo = await fetchChannelInfo(channelId);
    if (!channelInfo) {
      return { success: false, error: "채널을 찾을 수 없습니다." };
    }

    const data = await getStorage(["streamers"]);
    const streamers = data.streamers || [];

    // 중복 체크
    if (streamers.some(s => s.channelId === channelId)) {
      return { success: false, error: "이미 등록된 스트리머입니다." };
    }

    // 현재 생방송 상태도 확인
    let liveStatus = null;
    try {
      liveStatus = await fetchLiveStatus(channelId);
    } catch (e) { /* 무시 */ }

    const newStreamer = {
      channelId: channelId,
      name: channelInfo.channelName || channelId,
      profileImageUrl: channelInfo.channelImageUrl || "",
      isLive: liveStatus?.status === "OPEN",
      liveTitle: liveStatus?.liveTitle || "",
      openDate: liveStatus?.openDate || null,
      lastChecked: Date.now(),
      addedAt: Date.now(),
      autoOpen: true
    };

    streamers.push(newStreamer);
    await setStorage({ streamers });

    // 상태 캐시 초기화
    stateCache[channelId] = {
      wasLive: newStreamer.isLive,
      backoff: 0
    };

    return { success: true, streamer: newStreamer };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ── ON/OFF 토글 처리 ──────────────────────────────────────
async function handleToggleAutoOpen(channelId) {
  const data = await getStorage(["streamers"]);
  const streamers = data.streamers || [];
  const idx = streamers.findIndex(s => s.channelId === channelId);

  if (idx === -1) return { success: false, error: "스트리머를 찾을 수 없습니다." };

  // 토글
  const newState = streamers[idx].autoOpen === false ? true : false;
  streamers[idx].autoOpen = newState;
  await setStorage({ streamers });

  // OFF로 전환 시 탭 추적 정리 (더 이상 자동 재열기 안 함)
  if (!newState) {
    delete openedTabs[channelId];
  }

  return { success: true, autoOpen: newState };
}

// ── 스트리머 삭제 처리 ─────────────────────────────────────
async function handleRemoveStreamer(channelId) {
  const data = await getStorage(["streamers"]);
  const streamers = (data.streamers || []).filter(s => s.channelId !== channelId);
  await setStorage({ streamers });
  delete stateCache[channelId];
  return { success: true };
}

// ── 유틸리티 함수 ──────────────────────────────────────────
function getStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, resolve);
  });
}

function setStorage(data) {
  return new Promise((resolve) => {
    chrome.storage.local.set(data, resolve);
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
