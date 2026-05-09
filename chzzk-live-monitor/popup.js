// ============================================================
// 팝업 UI 로직 - 스트리머 관리 + 설정
// ============================================================

document.addEventListener("DOMContentLoaded", () => {
  const inputChannel = document.getElementById("input-channel");
  const btnAdd = document.getElementById("btn-add");
  const btnRefresh = document.getElementById("btn-refresh");
  const btnSettings = document.getElementById("btn-settings");
  const btnDarkmode = document.getElementById("btn-darkmode");
  const streamerList = document.getElementById("streamer-list");
  const settingsPanel = document.getElementById("settings-panel");

  // 설정 요소
  const settingInterval = document.getElementById("setting-interval");
  const settingNotification = document.getElementById("setting-notification");
  const settingAutoStream = document.getElementById("setting-auto-stream");
  const settingAutoTimer = document.getElementById("setting-auto-timer");
  const tagListEl = document.getElementById("tag-list");
  const inputNewTag = document.getElementById("input-new-tag");
  const btnAddTag = document.getElementById("btn-add-tag");
  const btnSaveSettings = document.getElementById("btn-save-settings");

  let currentSettings = {};
  let currentTags = [];

  // ── 초기 로드 ──────────────────────────────────────────
  loadStreamers();
  loadSettings();
  loadDarkMode();

  // ── 이벤트 바인딩 ──────────────────────────────────────
  btnAdd.addEventListener("click", addStreamer);
  inputChannel.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addStreamer();
  });

  btnRefresh.addEventListener("click", () => {
    btnRefresh.classList.add("spinning");
    chrome.runtime.sendMessage({ type: "FORCE_CHECK" }, () => {
      setTimeout(() => {
        btnRefresh.classList.remove("spinning");
        loadStreamers();
      }, 2000);
    });
  });

  btnSettings.addEventListener("click", () => {
    settingsPanel.classList.toggle("hidden");
  });

  btnDarkmode.addEventListener("click", toggleDarkMode);

  btnAddTag.addEventListener("click", addTag);
  inputNewTag.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addTag();
  });

  btnSaveSettings.addEventListener("click", saveSettings);

  // ── 스트리머 추가 ──────────────────────────────────────
  async function addStreamer() {
    let value = inputChannel.value.trim();
    if (!value) return;

    // URL에서 채널 ID 추출
    const channelId = extractChannelId(value);
    if (!channelId) {
      showToast("올바른 채널 ID나 URL을 입력해주세요.");
      return;
    }

    btnAdd.disabled = true;
    btnAdd.textContent = "확인 중...";

    chrome.runtime.sendMessage(
      { type: "ADD_STREAMER", channelId },
      (response) => {
        btnAdd.disabled = false;
        btnAdd.textContent = "추가";

        if (response?.success) {
          inputChannel.value = "";
          loadStreamers();
          showToast(`${response.streamer.name} 추가 완료!`);
        } else {
          showToast(response?.error || "추가 실패");
        }
      }
    );
  }

  // ── 채널 ID 추출 ───────────────────────────────────────
  function extractChannelId(input) {
    // URL 형태: https://chzzk.naver.com/live/xxxxx 또는 https://chzzk.naver.com/xxxxx
    const urlPattern = /chzzk\.naver\.com\/(?:live\/)?([a-f0-9]{32})/i;
    const match = input.match(urlPattern);
    if (match) return match[1];

    // 32자 hex 형태의 채널 ID 직접 입력
    const idPattern = /^[a-f0-9]{32}$/i;
    if (idPattern.test(input)) return input;

    return null;
  }

  // ── 스트리머 목록 로드 ─────────────────────────────────
  function loadStreamers() {
    chrome.storage.local.get(["streamers"], (data) => {
      const streamers = data.streamers || [];
      renderStreamers(streamers);
    });
  }

  // ── 스트리머 렌더링 ────────────────────────────────────
  function renderStreamers(streamers) {
    if (streamers.length === 0) {
      streamerList.innerHTML = '<div class="empty-state">등록된 스트리머가 없습니다.</div>';
      return;
    }

    streamerList.innerHTML = streamers.map(s => `
      <div class="streamer-card ${s.isLive ? "is-live" : ""}" data-id="${s.channelId}">
        <div class="streamer-info">
          <img class="streamer-avatar" src="${s.profileImageUrl || "icons/icon48.png"}" alt="" onerror="this.src='icons/icon48.png'">
          <div class="streamer-details">
            <div class="streamer-name">
              <span class="status-dot ${s.isLive ? "live" : "offline"}"></span>
              ${escapeHtml(s.name)}
              ${s.isLive ? '<span class="live-badge">LIVE</span>' : ""}
            </div>
            <div class="streamer-title">${s.isLive ? escapeHtml(s.liveTitle) : "오프라인"}</div>
          </div>
        </div>
        <div class="streamer-actions">
          <button class="btn-small btn-toggle ${s.autoOpen !== false ? "btn-on" : "btn-off"}" data-id="${s.channelId}">${s.autoOpen !== false ? "ON" : "OFF"}</button>
          ${s.isLive ? `<button class="btn-small btn-watch" data-id="${s.channelId}">시청</button>` : ""}
          <button class="btn-small btn-timer" data-id="${s.channelId}" data-name="${escapeHtml(s.name)}" data-title="${escapeHtml(s.liveTitle || "")}" data-open-date="${s.openDate || ""}">타이머</button>
          <button class="btn-small btn-danger btn-remove" data-id="${s.channelId}">삭제</button>
        </div>
      </div>
    `).join("");

    // 이벤트 바인딩 - ON/OFF 토글
    streamerList.querySelectorAll(".btn-toggle").forEach(btn => {
      btn.addEventListener("click", () => {
        chrome.runtime.sendMessage(
          { type: "TOGGLE_AUTO_OPEN", channelId: btn.dataset.id },
          (response) => {
            if (response?.success) {
              loadStreamers();
              showToast(response.autoOpen ? "자동 열기 ON" : "자동 열기 OFF");
            }
          }
        );
      });
    });

    streamerList.querySelectorAll(".btn-watch").forEach(btn => {
      btn.addEventListener("click", () => {
        chrome.tabs.create({ url: `https://chzzk.naver.com/live/${btn.dataset.id}` });
      });
    });

    streamerList.querySelectorAll(".btn-timer").forEach(btn => {
      btn.addEventListener("click", () => {
        const url = chrome.runtime.getURL("timer.html") +
          `?channelId=${encodeURIComponent(btn.dataset.id)}` +
          `&name=${encodeURIComponent(btn.dataset.name)}` +
          `&title=${encodeURIComponent(btn.dataset.title)}` +
          `&openDate=${encodeURIComponent(btn.dataset.openDate)}`;
        chrome.tabs.create({ url });
      });
    });

    streamerList.querySelectorAll(".btn-remove").forEach(btn => {
      btn.addEventListener("click", () => {
        if (confirm("이 스트리머를 삭제할까요?")) {
          chrome.runtime.sendMessage(
            { type: "REMOVE_STREAMER", channelId: btn.dataset.id },
            () => loadStreamers()
          );
        }
      });
    });
  }

  // ── 설정 로드 ──────────────────────────────────────────
  function loadSettings() {
    chrome.storage.local.get(["settings"], (data) => {
      currentSettings = data.settings || {};
      settingInterval.value = currentSettings.pollIntervalSec || 60;
      settingNotification.checked = currentSettings.notificationEnabled !== false;
      settingAutoStream.checked = currentSettings.autoOpenStream !== false;
      settingAutoTimer.checked = currentSettings.autoOpenTimer !== false;
      currentTags = currentSettings.tagPresets || ["웃김", "명장면", "사건", "감동", "중요"];
      renderTags();
    });
  }

  // ── 설정 저장 ──────────────────────────────────────────
  function saveSettings() {
    const settings = {
      ...currentSettings,
      pollIntervalSec: Math.max(30, Math.min(300, parseInt(settingInterval.value) || 60)),
      notificationEnabled: settingNotification.checked,
      autoOpenStream: settingAutoStream.checked,
      autoOpenTimer: settingAutoTimer.checked,
      tagPresets: currentTags
    };

    chrome.runtime.sendMessage(
      { type: "UPDATE_SETTINGS", settings },
      () => {
        showToast("설정 저장 완료!");
        currentSettings = settings;
      }
    );
  }

  // ── 태그 관리 ──────────────────────────────────────────
  function renderTags() {
    tagListEl.innerHTML = currentTags.map((tag, i) => `
      <span class="tag-chip">
        ${escapeHtml(tag)}
        <button class="tag-remove" data-index="${i}">&times;</button>
      </span>
    `).join("");

    tagListEl.querySelectorAll(".tag-remove").forEach(btn => {
      btn.addEventListener("click", () => {
        currentTags.splice(parseInt(btn.dataset.index), 1);
        renderTags();
      });
    });
  }

  function addTag() {
    const tag = inputNewTag.value.trim();
    if (!tag) return;
    if (currentTags.includes(tag)) {
      showToast("이미 있는 태그입니다.");
      return;
    }
    currentTags.push(tag);
    inputNewTag.value = "";
    renderTags();
  }

  // ── 다크모드 ──────────────────────────────────────────
  function loadDarkMode() {
    chrome.storage.local.get(["settings"], (data) => {
      if (data.settings?.darkMode) {
        document.body.classList.add("dark");
      }
    });
  }

  function toggleDarkMode() {
    document.body.classList.toggle("dark");
    const isDark = document.body.classList.contains("dark");
    chrome.storage.local.get(["settings"], (data) => {
      const settings = data.settings || {};
      settings.darkMode = isDark;
      chrome.storage.local.set({ settings });
    });
  }

  // ── 유틸 ──────────────────────────────────────────────
  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function showToast(message) {
    const existing = document.querySelector(".toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.className = "toast";
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add("show"), 10);
    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  }
});
