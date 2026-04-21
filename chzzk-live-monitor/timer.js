// ============================================================
// 편집점 타이머 - 기존 Live_split.py 기능 웹 구현
// 추가: 시간 보정, 태그 프리셋, 자동 저장, 다크모드, 방송 동기화
// ============================================================

(function () {
  "use strict";

  // ── URL 파라미터 ──────────────────────────────────────
  const params = new URLSearchParams(window.location.search);
  const channelId = params.get("channelId") || "";
  const streamerName = params.get("name") || "알 수 없음";
  const streamTitle = params.get("title") || "";
  const openDateStr = params.get("openDate") || "";

  // ── 상태 변수 ─────────────────────────────────────────
  let running = false;
  let baseSeconds = 0;
  let startPerf = null;
  let memoRows = [];
  let rebangCount = 0;
  let selectedTag = "";
  let tagPresets = ["웃김", "명장면", "사건", "감동", "중요"];
  let autoSaveTimer = null;

  // ── DOM 요소 ──────────────────────────────────────────
  const timerDisplay = document.getElementById("timer-display");
  const btnStart = document.getElementById("btn-start");
  const btnPause = document.getElementById("btn-pause");
  const btnReset = document.getElementById("btn-reset");
  const inputAdjust = document.getElementById("input-adjust");
  const btnAdjustPlus = document.getElementById("btn-adjust-plus");
  const btnAdjustMinus = document.getElementById("btn-adjust-minus");
  const btnSync = document.getElementById("btn-sync");
  const btnMark = document.getElementById("btn-mark");
  const btnRebang = document.getElementById("btn-rebang");
  const btnSave = document.getElementById("btn-save");
  const tagPresetsEl = document.getElementById("tag-presets");
  const memoList = document.getElementById("memo-list");
  const statusText = document.getElementById("status-text");
  const autosaveIndicator = document.getElementById("autosave-indicator");
  const streamerNameEl = document.getElementById("streamer-name");
  const streamTitleEl = document.getElementById("stream-title");
  const btnDarkmode = document.getElementById("btn-timer-darkmode");

  // ── 초기화 ────────────────────────────────────────────
  function init() {
    // 방송 정보 표시
    streamerNameEl.textContent = streamerName + " - 편집점 타이머";
    if (streamTitle) {
      streamTitleEl.textContent = streamTitle;
    }
    document.title = `${streamerName} 편집점 타이머`;

    // 다크모드 로드
    loadDarkMode();

    // 태그 프리셋 로드
    loadTagPresets();

    // 자동 저장 복구 시도
    tryRestoreAutoSave();

    // 이벤트 바인딩
    bindEvents();

    // 타이머 디스플레이 업데이트 루프
    requestAnimationFrame(updateDisplay);

    // 자동 저장 시작 (30초 간격)
    autoSaveTimer = setInterval(autoSave, 30000);

    // 방송 시작 시간 자동 동기화 + 타이머 자동 시작
    if (openDateStr) {
      syncWithStreamStart(openDateStr);
      startTimer();
    } else if (channelId) {
      // openDate가 없으면 API에서 가져와서 동기화 후 시작
      fetchAndSyncTime().then(() => {
        startTimer();
      });
    } else {
      // 채널 정보 없이 열린 경우에도 바로 시작
      startTimer();
    }

    setStatus("타이머 자동 시작됨");
  }

  // ── 이벤트 바인딩 ─────────────────────────────────────
  function bindEvents() {
    btnStart.addEventListener("click", startTimer);
    btnPause.addEventListener("click", pauseTimer);
    btnReset.addEventListener("click", resetTimer);
    btnAdjustPlus.addEventListener("click", () => adjustTime(1));
    btnAdjustMinus.addEventListener("click", () => adjustTime(-1));
    btnSync.addEventListener("click", () => {
      if (channelId) {
        fetchAndSyncTime();
      } else if (openDateStr) {
        syncWithStreamStart(openDateStr);
      } else {
        setStatus("동기화할 방송 정보가 없습니다.");
      }
    });
    btnMark.addEventListener("click", addEditPoint);
    btnRebang.addEventListener("click", addRebangPoint);
    btnSave.addEventListener("click", saveNotes);
    btnDarkmode.addEventListener("click", toggleDarkMode);

    // 백그라운드에서 자동 저장 메시지 수신
    if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg.type === "AUTO_SAVE_AND_FINISH") {
          setStatus("방송 종료 감지 - 자동 저장 중...");
          pauseTimer();
          if (memoRows.length > 0) {
            saveNotes();
            setStatus("방송 종료 10분 경과 - 자동 저장 완료!");
          } else {
            setStatus("방송 종료 10분 경과 - 저장할 편집점 없음");
          }
        }
      });
    }

    // 단축키
    document.addEventListener("keydown", (e) => {
      // 입력 필드에 포커스 있으면 Enter만 편집점 추가에서 제외
      const isInput = e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA";

      if (e.key === "F8") {
        e.preventDefault();
        addEditPoint();
      } else if (e.key === "Enter" && !isInput) {
        e.preventDefault();
        addEditPoint();
      } else if (e.ctrlKey && e.key === "s") {
        e.preventDefault();
        saveNotes();
      }
    });
  }

  // ── 타이머 로직 ───────────────────────────────────────
  function getCurrentSeconds() {
    if (running && startPerf !== null) {
      return baseSeconds + (performance.now() - startPerf) / 1000;
    }
    return baseSeconds;
  }

  function formatSeconds(totalSec) {
    totalSec = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }

  function pad2(n) {
    return n.toString().padStart(2, "0");
  }

  function updateDisplay() {
    timerDisplay.textContent = formatSeconds(getCurrentSeconds());
    requestAnimationFrame(updateDisplay);
  }

  function startTimer() {
    if (running) {
      setStatus("이미 타이머가 실행 중입니다.");
      return;
    }
    startPerf = performance.now();
    running = true;
    btnStart.classList.add("active");
    setStatus("타이머 시작");
  }

  function pauseTimer() {
    if (!running) {
      setStatus("현재 일시정지 상태입니다.");
      return;
    }
    baseSeconds = getCurrentSeconds();
    startPerf = null;
    running = false;
    btnStart.classList.remove("active");
    setStatus("타이머 일시정지");
  }

  function resetTimer() {
    running = false;
    startPerf = null;
    baseSeconds = 0;
    btnStart.classList.remove("active");
    setStatus("타이머 초기화 완료");
  }

  // ── 시간 보정 ─────────────────────────────────────────
  function adjustTime(direction) {
    const adjustSec = parseTimeString(inputAdjust.value);
    if (adjustSec === null) {
      setStatus("보정 시간 형식이 잘못되었습니다. (HH:MM:SS)");
      return;
    }

    const delta = adjustSec * direction;

    if (running) {
      baseSeconds += delta;
      // baseSeconds가 음수가 되면 startPerf도 조정
      if (getCurrentSeconds() < 0) {
        baseSeconds = -(performance.now() - startPerf) / 1000;
      }
    } else {
      baseSeconds = Math.max(0, baseSeconds + delta);
    }

    const sign = direction > 0 ? "+" : "-";
    setStatus(`시간 보정: ${sign}${formatSeconds(adjustSec)}`);
  }

  // ── 방송 시작 시간 자동 동기화 ────────────────────────
  function syncWithStreamStart(dateStr) {
    try {
      const openTime = new Date(dateStr).getTime();
      if (isNaN(openTime)) {
        setStatus("방송 시작 시간을 파싱할 수 없습니다.");
        return;
      }

      const now = Date.now();
      const elapsedSec = (now - openTime) / 1000;

      if (elapsedSec < 0) {
        setStatus("방송이 아직 시작되지 않았습니다.");
        return;
      }

      baseSeconds = elapsedSec;
      if (running) {
        startPerf = performance.now();
      }

      setStatus(`방송 시작 시간 동기화 완료: ${formatSeconds(elapsedSec)} 경과`);
    } catch (e) {
      setStatus("동기화 실패: " + e.message);
    }
  }

  async function fetchAndSyncTime() {
    try {
      setStatus("방송 시작 시간 조회 중...");
      const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { type: "GET_LIVE_STATUS", channelId },
          resolve
        );
      });

      if (response?.success && response.data?.openDate) {
        syncWithStreamStart(response.data.openDate);
      } else {
        setStatus("방송 시작 시간을 가져올 수 없습니다.");
      }
    } catch (e) {
      setStatus("동기화 실패: " + e.message);
    }
  }

  // ── 편집점 추가 ───────────────────────────────────────
  function addEditPoint() {
    const timestamp = formatSeconds(getCurrentSeconds());
    const id = "memo-" + Date.now();

    const row = {
      id,
      type: "memo",
      time: timestamp,
      timeSec: getCurrentSeconds(),
      tag: selectedTag,
      memo: ""
    };

    memoRows.push(row);
    renderMemoRow(row);
    setStatus(`편집점 추가됨: ${timestamp}`);

    // 목록 맨 아래로 스크롤
    setTimeout(() => {
      memoList.scrollTop = memoList.scrollHeight;
    }, 50);
  }

  // ── 리방 추가 ─────────────────────────────────────────
  function addRebangPoint() {
    rebangCount++;
    const id = "rebang-" + Date.now();
    const text = `----------- 리방 ${rebangCount} -----------`;

    const row = {
      id,
      type: "separator",
      text
    };

    memoRows.push(row);
    renderSeparatorRow(row);

    // 타이머 리셋 (진행 중이면 다시 시작)
    const wasRunning = running;
    baseSeconds = 0;
    startPerf = null;
    running = false;

    if (wasRunning) {
      startPerf = performance.now();
      running = true;
    }

    setStatus(`리방 추가됨 / 타이머 00:00:00부터 다시 시작`);

    setTimeout(() => {
      memoList.scrollTop = memoList.scrollHeight;
    }, 50);
  }

  // ── 메모 행 렌더링 ────────────────────────────────────
  function renderMemoRow(row) {
    const el = document.createElement("div");
    el.className = "memo-row";
    el.dataset.id = row.id;
    el.innerHTML = `
      <span class="memo-time">${row.time}</span>
      <span class="memo-tag-display">${row.tag ? `<span class="tag-chip small">${escapeHtml(row.tag)}</span>` : ""}</span>
      <input class="memo-input" type="text" placeholder="메모 입력..." value="${escapeHtml(row.memo)}" data-id="${row.id}">
      <button class="btn-small btn-danger memo-delete" data-id="${row.id}">삭제</button>
    `;

    memoList.appendChild(el);

    // 메모 입력 포커스
    const input = el.querySelector(".memo-input");
    input.focus();

    // 메모 내용 변경 시 동기화
    input.addEventListener("input", () => {
      const r = memoRows.find(m => m.id === row.id);
      if (r) r.memo = input.value;
    });

    // 삭제 버튼
    el.querySelector(".memo-delete").addEventListener("click", () => {
      deleteRow(row.id);
    });
  }

  function renderSeparatorRow(row) {
    const el = document.createElement("div");
    el.className = "memo-row separator-row";
    el.dataset.id = row.id;
    el.innerHTML = `
      <span class="separator-text">${escapeHtml(row.text)}</span>
      <button class="btn-small btn-danger memo-delete" data-id="${row.id}">삭제</button>
    `;
    memoList.appendChild(el);

    el.querySelector(".memo-delete").addEventListener("click", () => {
      deleteRow(row.id);
    });
  }

  function deleteRow(id) {
    const idx = memoRows.findIndex(r => r.id === id);
    if (idx === -1) return;
    memoRows.splice(idx, 1);

    const el = memoList.querySelector(`[data-id="${id}"]`);
    if (el) el.remove();

    setStatus("항목 삭제됨");
  }

  // ── 태그 프리셋 ───────────────────────────────────────
  function loadTagPresets() {
    if (typeof chrome !== "undefined" && chrome.storage) {
      chrome.storage.local.get(["settings"], (data) => {
        if (data.settings?.tagPresets) {
          tagPresets = data.settings.tagPresets;
        }
        renderTagPresets();
      });
    } else {
      renderTagPresets();
    }
  }

  function renderTagPresets() {
    tagPresetsEl.innerHTML = `
      <button class="tag-btn ${selectedTag === "" ? "active" : ""}" data-tag="">없음</button>
      ${tagPresets.map(tag => `
        <button class="tag-btn ${selectedTag === tag ? "active" : ""}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
      `).join("")}
    `;

    tagPresetsEl.querySelectorAll(".tag-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        selectedTag = btn.dataset.tag;
        tagPresetsEl.querySelectorAll(".tag-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
      });
    });
  }

  // ── 저장 ──────────────────────────────────────────────
  function saveNotes() {
    if (memoRows.length === 0) {
      setStatus("저장할 편집점이 없습니다.");
      return;
    }

    const text = buildSaveText();
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const timeStr = `${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    const safeName = streamerName.replace(/[<>:"/\\|?*]/g, "_");
    const filename = `${dateStr}_${safeName}_편집점메모_${timeStr}.txt`;

    // Blob으로 다운로드
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);

    setStatus(`저장 완료: ${filename}`);
  }

  function buildSaveText() {
    const lines = [];

    // 방송 정보 헤더
    lines.push(`스트리머: ${streamerName}`);
    if (streamTitle) lines.push(`방송 제목: ${streamTitle}`);
    if (openDateStr) {
      try {
        const d = new Date(openDateStr);
        lines.push(`방송 시작: ${d.toLocaleString("ko-KR")}`);
      } catch (e) { /* 무시 */ }
    }
    lines.push(`저장 시각: ${new Date().toLocaleString("ko-KR")}`);
    lines.push("─".repeat(40));
    lines.push("");

    for (const row of memoRows) {
      if (row.type === "memo") {
        // 입력 필드에서 현재 값 가져오기
        const inputEl = document.querySelector(`.memo-input[data-id="${row.id}"]`);
        const memo = inputEl ? inputEl.value.trim() : row.memo;
        const tagStr = row.tag ? `[${row.tag}] ` : "";
        lines.push(`${row.time} / ${tagStr}${memo}`);
      } else if (row.type === "separator") {
        lines.push("");
        lines.push(row.text);
        lines.push("");
      }
    }

    return lines.join("\n").trimEnd() + "\n";
  }

  // ── 자동 저장 (localStorage) ──────────────────────────
  function autoSave() {
    if (memoRows.length === 0) return;

    try {
      // 메모 입력값 동기화
      for (const row of memoRows) {
        if (row.type === "memo") {
          const inputEl = document.querySelector(`.memo-input[data-id="${row.id}"]`);
          if (inputEl) row.memo = inputEl.value;
        }
      }

      const data = {
        channelId,
        streamerName,
        streamTitle,
        openDateStr,
        memoRows,
        rebangCount,
        baseSeconds: getCurrentSeconds(),
        running,
        savedAt: Date.now()
      };

      localStorage.setItem("chzzk-timer-autosave", JSON.stringify(data));
      autosaveIndicator.textContent = `자동 저장: ${new Date().toLocaleTimeString("ko-KR")}`;
    } catch (e) {
      console.warn("자동 저장 실패:", e);
    }
  }

  function tryRestoreAutoSave() {
    try {
      const saved = localStorage.getItem("chzzk-timer-autosave");
      if (!saved) return;

      const data = JSON.parse(saved);

      // 같은 채널의 데이터만 복구 (10분 이내)
      if (data.channelId !== channelId) return;
      if (Date.now() - data.savedAt > 10 * 60 * 1000) return;

      // 복구 확인
      if (!confirm(`이전 자동 저장 데이터가 있습니다 (${data.memoRows.length}개 편집점).\n복구할까요?`)) {
        localStorage.removeItem("chzzk-timer-autosave");
        return;
      }

      memoRows = data.memoRows || [];
      rebangCount = data.rebangCount || 0;
      baseSeconds = data.baseSeconds || 0;

      // UI에 렌더링
      for (const row of memoRows) {
        if (row.type === "memo") {
          renderMemoRow(row);
        } else if (row.type === "separator") {
          renderSeparatorRow(row);
        }
      }

      setStatus(`자동 저장 복구 완료 (${memoRows.length}개 편집점)`);
    } catch (e) {
      console.warn("자동 저장 복구 실패:", e);
    }
  }

  // ── 다크모드 ──────────────────────────────────────────
  function loadDarkMode() {
    if (typeof chrome !== "undefined" && chrome.storage) {
      chrome.storage.local.get(["settings"], (data) => {
        if (data.settings?.darkMode) {
          document.body.classList.add("dark");
        }
      });
    }
  }

  function toggleDarkMode() {
    document.body.classList.toggle("dark");
    if (typeof chrome !== "undefined" && chrome.storage) {
      const isDark = document.body.classList.contains("dark");
      chrome.storage.local.get(["settings"], (data) => {
        const settings = data.settings || {};
        settings.darkMode = isDark;
        chrome.storage.local.set({ settings });
      });
    }
  }

  // ── 유틸 ──────────────────────────────────────────────
  function parseTimeString(value) {
    try {
      const parts = value.trim().split(":");
      if (parts.length !== 3) return null;
      const [h, m, s] = parts.map(Number);
      if (isNaN(h) || isNaN(m) || isNaN(s)) return null;
      if (h < 0 || m < 0 || s < 0 || m >= 60 || s >= 60) return null;
      return h * 3600 + m * 60 + s;
    } catch (e) {
      return null;
    }
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str || "";
    return div.innerHTML;
  }

  function setStatus(msg) {
    statusText.textContent = msg;
  }

  // ── 시작 ──────────────────────────────────────────────
  init();
})();
