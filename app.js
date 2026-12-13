(function () {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const SESSION_KEY = "ai_office_session_token";
  const EMAIL_KEY = "ai_office_user_email";
  const MODE_KEY = "ai_office_room_mode";
  const TURNS_KEY = "ai_office_room_turns";
  const PARTY_KEY = "ai_office_room_party";
  const TURN_OPTIONS = { 2: [4, 6, 8], 3: [3, 6, 9] };
  const ROLE_LABEL = { muse: "메타 뮤즈", claude: "클로드", pickle: "피클 AI" };

  let token = sessionStorage.getItem(SESSION_KEY) || "";
  let userEmail = sessionStorage.getItem(EMAIL_KEY) || "";
  let directiveTarget = "web";
  let roomMode = sessionStorage.getItem(MODE_KEY) || "single";
  let roomTurns = Number(sessionStorage.getItem(TURNS_KEY) || "4");
  let roomParty = Number(sessionStorage.getItem(PARTY_KEY) || "2");
  let currentClaudeId = "";
  let hiddenIds = new Set();
  let directiveTimer = null;
  let roomTimer = null;

  const $ = (id) => document.getElementById(id);

  function roleOf(item) {
    if (item.source === "pickle") return "pickle";
    if (item.source === "claude") return "claude";
    return "muse";
  }

  function clipText(text, max) {
    const s = String(text || "").trim();
    return s.length > max ? s.slice(0, max) + " …" : s;
  }

  function showLogin(errMsg) {
    token = "";
    sessionStorage.removeItem(SESSION_KEY);
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    $("app-shell").classList.add("hidden");
    $("login-gate").classList.remove("hidden");
    if (errMsg) {
      $("login-error").textContent = errMsg;
      $("login-error").classList.remove("hidden");
    } else {
      $("login-error").classList.add("hidden");
    }
  }

  function showApp() {
    $("login-gate").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    $("user-email-label").textContent = userEmail;
    syncComposerUI();
    refreshAll();
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    directiveTimer = setInterval(loadFeed, 25000);
    roomTimer = setInterval(loadFeed, 28000);
  }

  async function api(path, options = {}) {
    const base = (cfg.RELAY_BASE_URL || "").replace(/\/+$/, "");
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`${base}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      showLogin("세션이 만료되었습니다. 다시 로그인해 주세요.");
      throw new Error("401");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    return data;
  }

  function initGoogle() {
    const cid = cfg.GOOGLE_CLIENT_ID || "";
    if (!cid || cid.includes("YOUR_GOOGLE_CLIENT_ID")) {
      $("config-warning").classList.remove("hidden");
      return;
    }
    if (!window.google || !window.google.accounts) {
      setTimeout(initGoogle, 300);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: cid,
      callback: async (resp) => {
        try {
          const data = await api("/api/auth/google", {
            method: "POST",
            body: JSON.stringify({ id_token: resp.credential }),
          });
          token = data.token;
          userEmail = data.email || "";
          sessionStorage.setItem(SESSION_KEY, token);
          sessionStorage.setItem(EMAIL_KEY, userEmail);
          showApp();
        } catch (e) {
          showLogin(e.message || "로그인에 실패했습니다.");
        }
      },
    });
    window.google.accounts.id.renderButton($("google-btn-wrap"), {
      theme: "outline",
      size: "large",
      width: 280,
    });
  }

  function stripFirstTurnPrefix(text, item) {
    if ((item.turn_index || 1) === 1 && (item.max_turns || 1) >= 2) {
      return text.replace(/^\[자동 회의\s+\d+\/\d+\]\s*[^:\n]*:\s*/, "");
    }
    return text;
  }

  function renderDirectives(items) {
    const list = $("directive-list");
    list.innerHTML = "";
    const singles = items.filter((x) => (x.max_turns || 1) === 1).slice().reverse();
    const unacked = singles.filter((x) => x.status === "done" && !x.acked).map((x) => x.id);
    if (unacked.length > 0) {
      api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ ids: unacked }) }).catch(() => {});
    }
    if (singles.length === 0) {
      list.innerHTML = `<div class="status-text" style="text-align:center;padding:24px;">아직 지시 내역이 없습니다.</div>`;
      return;
    }
    for (const it of singles) {
      const card = document.createElement("div");
      card.className = "directive-item";
      const targetLabel = it.source === "pickle" ? "🥒 피클 AI" : "✨ 메타 뮤즈";
      const statusHtml = it.status === "done"
        ? `<span class="badge-done">완료</span>`
        : `<span class="badge-pending">대기 중</span>`;
      card.innerHTML = `
        <div class="directive-meta"><span>${targetLabel}</span>${statusHtml}</div>
        <div class="directive-q"></div>
        ${it.reply ? `<div class="directive-a"></div>` : `<div class="status-text">다음 답변을 기다려요…</div>`}
      `;
      card.querySelector(".directive-q").textContent = it.message;
      if (it.reply) card.querySelector(".directive-a").textContent = it.reply;
      list.appendChild(card);
    }
  }

  function appendBubble({ who, name, text, badge }) {
    const feed = $("room-feed");
    const row = document.createElement("div");
    row.className = `msg-row ${who === "user" ? "user" : "agent"}`;

    if (who !== "user") {
      const av = document.createElement("div");
      av.className = `avatar ${who}`;
      av.textContent = who === "pickle" ? "🥒" : who === "claude" ? "C" : "✨";
      row.appendChild(av);
    }

    const col = document.createElement("div");
    col.className = "msg-col";

    const nm = document.createElement("div");
    nm.className = "msg-name";
    nm.textContent = name;
    if (badge) {
      const b = document.createElement("span");
      b.className = "turn-badge";
      b.textContent = badge;
      nm.appendChild(b);
    }
    col.appendChild(nm);

    const bub = document.createElement("div");
    bub.className = `bubble ${who}`;
    bub.textContent = text;
    col.appendChild(bub);

    row.appendChild(col);
    feed.appendChild(row);
  }

  function buildClaudePrompt(item, items) {
    const topic = item.topic || "자동 회의";
    const total = item.max_turns || 3;
    const turn = item.turn_index || 1;
    const meeting = items
      .filter((x) => x.meeting_id && x.meeting_id === item.meeting_id)
      .sort((a, b) => Number(a.turn_index || 0) - Number(b.turn_index || 0));
    const spoken = meeting.filter((x) => x.reply && x.status === "done" && (x.turn_index || 1) >= 2);
    const lines = [
      "우리는 지금 3자 회의를 하고 있어. 참여자는 메타 뮤즈, 클로드(너), 피클 AI야.",
      "",
      `[회의 주제] ${topic}`,
      `[진행] 총 ${total}턴 중 ${turn}번째 발언 차례 — 지금 발언자가 너(클로드)야.`,
      "",
      "[지금까지 발언]",
      `[1] 사용자(안건): ${clipText(topic, 600)}`,
    ];
    for (const x of spoken) {
      lines.push(`[${x.turn_index || "?"}] ${ROLE_LABEL[roleOf(x)]}: ${clipText(x.reply, 1500)}`);
    }
    if (!spoken.length) {
      lines.push("(아직 다른 참여자의 발언은 없어. 안건만 보고 첫 의견을 주면 돼.)");
    }
    lines.push(
      "",
      "요청: 앞선 발언을 읽고, 클로드로서 실현 가능한 제안과 검토·보완점을 5~8문장으로 정리해 줘.",
      "인사말이나 서론 없이 본론만 써 줘. 이 답변은 그대로 복사해서 회의에 붙여넣을 거야."
    );
    return lines.join("\n");
  }

  function pendingClaude(items) {
    const list = items.filter((x) => x.source === "claude" && x.status === "pending");
    return list.length ? list[list.length - 1] : null;
  }

  function renderClaudePanel(items) {
    const panel = $("claude-panel");
    const item = pendingClaude(items);
    if (!item) {
      panel.classList.add("hidden");
      currentClaudeId = "";
      return;
    }
    currentClaudeId = item.id;
    $("claude-panel-sub").textContent =
      `${item.topic || "자동 회의"} · ${item.turn_index || 1}/${item.max_turns || 3}턴 · 끝나면 피클 차례`;
    $("claude-prompt").value = buildClaudePrompt(item, items);
    panel.classList.remove("hidden");
  }

  function renderRoom(items) {
    const feed = $("room-feed");
    feed.innerHTML = "";
    const visible = items.filter((x) => !hiddenIds.has(x.id));
    let hasPending = false;

    for (const it of visible) {
      if (it.status === "pending") hasPending = true;
      const isMeeting = (it.max_turns || 1) >= 2;
      const turnBadge = isMeeting ? `회의 ${it.turn_index}/${it.max_turns}` : "";

      if ((it.turn_index || 1) >= 2) {
        const badge = document.createElement("div");
        badge.className = "relay-badge";
        badge.textContent = `🤝 회의 ${it.turn_index}/${it.max_turns} · ${ROLE_LABEL[roleOf(it)]} 차례`;
        feed.appendChild(badge);
      } else {
        appendBubble({
          who: "user",
          name: "나",
          text: stripFirstTurnPrefix(it.message, it),
          badge: turnBadge,
        });
      }

      if (it.reply) {
        const who = roleOf(it);
        appendBubble({ who, name: ROLE_LABEL[who], text: it.reply, badge: turnBadge });
      }
    }

    $("room-status").textContent = hasPending ? "다음 답변을 기다려요" : "28초마다 피드 동기화";
    feed.scrollTop = feed.scrollHeight;
  }

  async function loadFeed() {
    if (!token) return;
    try {
      const data = await api("/api/agent-chat/feed");
      const items = data.items || [];
      renderDirectives(items);
      renderClaudePanel(items);
      renderRoom(items);
      $("directive-status").textContent = `최근 확인: ${new Date().toLocaleTimeString("ko-KR")}`;
    } catch (e) {
      if (e.message !== "401") {
        $("room-status").textContent = `동기화 오류: ${e.message}`;
      }
    }
  }

  function refreshAll() {
    loadFeed();
  }

  function renderTurnPills() {
    const opts = TURN_OPTIONS[roomParty] || TURN_OPTIONS[2];
    if (!opts.includes(roomTurns)) roomTurns = opts[0];
    const wrap = $("turn-pills");
    wrap.innerHTML = "";
    for (const t of opts) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `turn-pill${t === roomTurns ? " active" : ""}`;
      b.dataset.turns = String(t);
      b.textContent = `${t}턴`;
      b.addEventListener("click", () => {
        roomTurns = t;
        sessionStorage.setItem(TURNS_KEY, String(roomTurns));
        syncComposerUI();
      });
      wrap.appendChild(b);
    }
  }

  function syncComposerUI() {
    document.querySelectorAll("#mode-toggle .mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === roomMode);
    });
    document.querySelectorAll("#party-pills .party-pill").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.party) === roomParty);
    });
    if (roomMode === "meeting") {
      $("party-pills").classList.remove("hidden");
      $("turn-pills").classList.remove("hidden");
      renderTurnPills();
      const three = roomParty === 3;
      $("composer-hint").textContent = three
        ? `3자 회의 (${roomTurns}턴): 메타 뮤즈 → 클로드(복사·붙여넣기) → 피클 AI 순환`
        : `2자 회의 (${roomTurns}턴): 메타 뮤즈와 피클 AI가 번갈아 발언합니다.`;
      $("room-input").placeholder = three
        ? `${roomTurns}턴 3자 회의 주제를 입력하세요`
        : `${roomTurns}턴 자동 회의 주제를 입력하세요`;
    } else {
      $("party-pills").classList.add("hidden");
      $("turn-pills").classList.add("hidden");
      $("composer-hint").textContent = "1회 질문 모드: 메타 뮤즈에게 바로 질문을 보냅니다.";
      $("room-input").placeholder = "에이전트에게 보낼 질문을 입력하세요";
    }
  }

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll("#target-pills .pill").forEach((p) => {
    p.addEventListener("click", () => {
      document.querySelectorAll("#target-pills .pill").forEach((x) => x.classList.remove("active"));
      p.classList.add("active");
      directiveTarget = p.dataset.target;
    });
  });

  document.querySelectorAll("#mode-toggle .mode-btn").forEach((b) => {
    b.addEventListener("click", () => {
      roomMode = b.dataset.mode;
      sessionStorage.setItem(MODE_KEY, roomMode);
      syncComposerUI();
    });
  });

  document.querySelectorAll("#party-pills .party-pill").forEach((b) => {
    b.addEventListener("click", () => {
      roomParty = Number(b.dataset.party);
      roomTurns = roomParty === 3 ? 3 : 4;
      sessionStorage.setItem(PARTY_KEY, String(roomParty));
      sessionStorage.setItem(TURNS_KEY, String(roomTurns));
      syncComposerUI();
    });
  });

  $("directive-send").addEventListener("click", async () => {
    const msg = $("directive-input").value.trim();
    if (!msg) return;
    $("directive-send").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source: directiveTarget, meeting_turns: 1 }),
      });
      $("directive-input").value = "";
      await loadFeed();
    } catch (e) {
      alert(e.message);
    } finally {
      $("directive-send").disabled = false;
    }
  });

  $("room-send").addEventListener("click", async () => {
    const msg = $("room-input").value.trim();
    if (!msg) return;
    $("room-send").disabled = true;
    try {
      const turns = roomMode === "meeting" ? roomTurns : 1;
      const payload = {
        message: msg,
        source: turns >= 2 ? "agent-room" : "web",
        meeting_turns: turns,
        topic: turns >= 2 ? msg.slice(0, 80) : undefined,
      };
      if (turns >= 2) {
        payload.participants = roomParty === 3 ? ["muse", "claude", "pickle"] : ["muse", "pickle"];
      }
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      $("room-input").value = "";
      await loadFeed();
    } catch (e) {
      alert(e.message);
    } finally {
      $("room-send").disabled = false;
    }
  });

  $("room-tidy-btn").addEventListener("click", async () => {
    if (hiddenIds.size > 0) {
      hiddenIds.clear();
      $("room-tidy-btn").textContent = "정리·되돌리기";
      await loadFeed();
      return;
    }
    const data = await api("/api/agent-chat/feed").catch(() => ({ items: [] }));
    for (const it of data.items || []) {
      if (it.status === "done") hiddenIds.add(it.id);
    }
    $("room-tidy-btn").textContent = "되돌리기";
    renderRoom(data.items || []);
  });

  $("claude-copy").addEventListener("click", async () => {
    const ta = $("claude-prompt");
    ta.focus();
    ta.select();
    try {
      await navigator.clipboard.writeText(ta.value);
      $("claude-status").textContent = "복사했습니다. claude.ai에 붙여넣으세요.";
    } catch (e) {
      $("claude-status").textContent = "자동 복사가 안 되면 위 글을 직접 선택해 복사하세요.";
    }
  });

  $("claude-submit").addEventListener("click", async () => {
    if (!currentClaudeId) return;
    const answer = $("claude-answer").value.trim();
    if (!answer) {
      $("claude-status").textContent = "클로드 답변을 붙여넣어 주세요.";
      return;
    }
    $("claude-submit").disabled = true;
    $("claude-status").textContent = "등록 중…";
    try {
      const data = await api("/api/muse-chat/reply", {
        method: "POST",
        body: JSON.stringify({ id: currentClaudeId, reply: answer }),
      });
      $("claude-answer").value = "";
      const next = data.next_item;
      $("claude-status").textContent = next
        ? `등록 완료 · ${ROLE_LABEL[roleOf(next)]} 차례로 넘겼습니다.`
        : "등록 완료.";
      await loadFeed();
    } catch (e) {
      $("claude-status").textContent = `등록 실패: ${e.message}`;
    } finally {
      $("claude-submit").disabled = false;
    }
  });

  $("refresh-btn").addEventListener("click", refreshAll);
  $("logout-btn").addEventListener("click", () => showLogin(""));

  if (token) {
    showApp();
  } else {
    initGoogle();
  }
})();
