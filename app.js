import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  get,
  push,
  update,
  remove,
  onValue,
  onDisconnect
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-database.js";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyABtusDRqJk1aaABQY40pF6F13tCNRFBoA",
  authDomain: "sacrememe.firebaseapp.com",
  databaseURL: "https://sacrememe-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "sacrememe",
  storageBucket: "sacrememe.firebasestorage.app",
  messagingSenderId: "740437562021",
  appId: "1:740437562021:web:f2c0a6af24b2cc5b14734c"
};

const AUDIO_URLS = {
  music: {
    lobby: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
    round: {
      type: "stream",
      src: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3",
      fallback: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3"
    },
    vote: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3",
    podium: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-4.mp3"
  },
  sfx: {
    join: "https://actions.google.com/sounds/v1/cartoon/pop.ogg",
    submit: "https://actions.google.com/sounds/v1/cartoon/clang_and_wobble.ogg",
    reroll: "https://actions.google.com/sounds/v1/cartoon/wood_plank_flicks.ogg",
    countdown: "https://actions.google.com/sounds/v1/alarms/beep_short.ogg",
    voteLike: "https://actions.google.com/sounds/v1/cartoon/slide_whistle_to_drum_hit.ogg",
    voteMid: "https://actions.google.com/sounds/v1/cartoon/cartoon_boing.ogg",
    voteNtm: "https://actions.google.com/sounds/v1/cartoon/concussive_hit_guitar_boing.ogg",
    podium: "https://actions.google.com/sounds/v1/alarms/bugle_tune.ogg"
  }
};

const POINTS = { like: 1000, mid: 0, ntm: -500 };
const TOTAL_ROUNDS = 10;
const ROUND_SECONDS = 90;
const VOTE_SECONDS = 90;
const MAX_REROLLS = 10;
const CROSSFADE_MS = 900;
const MAX_CHAT_MESSAGES = 60;
const DEFAULT_AVATAR = "assets/avatars/01.webp";

const state = {
  manifest: null,
  uid: null,
  roomCode: null,
  isHost: false,
  online: false,
  db: null,
  roomUnsubs: [],
  roomData: { meta: {}, players: {}, submissions: {}, votes: {}, chat: {} },
  profile: { name: "", avatar: DEFAULT_AVATAR },
  roundPhoto: null,
  rerollsLeft: MAX_REROLLS,
  lastRoundSeen: 0,
  lastVoteKeySeen: "",
  gameStartFxPlayed: false,
  submittedRound: 0,
  timerInterval: null,
  voteTimerInterval: null,
  countdownPlayed: false,
  transitioningKey: "",
  renderSeq: { round: 0, vote: 0 },
  inviteCodeFromUrl: "",
  activeDrawer: null,
  sendingChat: false,
  fxTimeout: null,
  audio: {
    muted: false,
    musicVol: 0.45,
    sfxVol: 0.8,
    currentPhase: null,
    slots: { A: createMusicSlot(), B: createMusicSlot() },
    activeSlot: "A"
  }
};

const $ = (id) => document.getElementById(id);

function logDiag(event, detail = "") {
  console.info(`[SM] ${event}`, detail);
}

function createMusicSlot() {
  const el = new Audio();
  el.preload = "auto";
  return { el, isStream: false, fadeRaf: null };
}

function encodeAssetUrl(path) {
  if (!path) return "";
  if (/^https?:\/\//i.test(path) || path.startsWith("data:")) return path;
  return encodeURI(path);
}

function triggerStageFx(mode, label) {
  const overlay = $("stage-fx");
  const text = $("stage-fx-text");
  if (!overlay || !text) return;
  clearTimeout(state.fxTimeout);
  overlay.classList.remove("hidden", "stage-fx--start", "stage-fx--goofy");
  text.textContent = label;
  void overlay.offsetWidth;
  overlay.classList.add(mode === "goofy" ? "stage-fx--goofy" : "stage-fx--start");
  state.fxTimeout = window.setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("stage-fx--start", "stage-fx--goofy");
  }, 860);
}

function triggerVoteStageAnim(kind) {
  const box = $("vote-canvas-box");
  if (!box) return;
  box.classList.remove("meme-stage--vote-like", "meme-stage--vote-mid", "meme-stage--vote-ntm");
  void box.offsetWidth;
  box.classList.add(`meme-stage--vote-${kind}`);
}

function showScreen(name) {
  for (const el of document.querySelectorAll(".screen")) {
    el.classList.add("hidden");
    el.classList.remove("screen--in");
  }
  const target = $(`screen-${name}`);
  if (!target) return;
  target.classList.remove("hidden");
  void target.offsetWidth;
  target.classList.add("screen--in");
}

function setDrawer(mode) {
  state.activeDrawer = mode;
  const rail = $("side-rail");
  const backdrop = $("drawer-backdrop");
  rail.classList.remove("drawer-open", "drawer-open--leaderboard", "drawer-open--chat");
  if (mode === "leaderboard" || mode === "chat") {
    rail.classList.add("drawer-open", `drawer-open--${mode}`);
    backdrop.classList.remove("hidden");
    if (mode === "chat") {
      window.setTimeout(() => {
        const list = $("chat-messages");
        list.scrollTop = list.scrollHeight;
        $("chat-input").focus();
      }, 80);
    }
  } else {
    backdrop.classList.add("hidden");
  }
}

function setTitleImageWithFallback(candidates) {
  const img = $("title-image");
  const fallback = $("title-fallback");
  const list = [...new Set((candidates || []).filter(Boolean))];
  let idx = 0;
  const tryNext = () => {
    if (idx >= list.length) {
      img.classList.add("hidden");
      fallback.classList.remove("hidden");
      return;
    }
    const candidate = list[idx++];
    img.onload = () => { fallback.classList.add("hidden"); img.classList.remove("hidden"); };
    img.onerror = tryNext;
    img.src = encodeAssetUrl(candidate);
  };
  tryNext();
}

async function loadManifest() {
  const res = await fetch("assets/manifest.json", { cache: "no-store" });
  if (!res.ok) throw new Error("Manifest introuvable");
  state.manifest = await res.json();
  setTitleImageWithFallback([state.manifest.titleImage, "assets/title.png", "assets/title.webp"]);
}

function getMusicEntry(phase) {
  const m = state.manifest;
  return m?.audio?.music?.[phase] ?? m?.music?.[phase] ?? AUDIO_URLS.music[phase] ?? null;
}

function getSfxSrc(key) {
  const m = state.manifest;
  const val = m?.audio?.sfx?.[key] ?? m?.sfx?.[key] ?? AUDIO_URLS.sfx[key] ?? null;
  if (!val) return null;
  return typeof val === "string" ? val : val.src || null;
}

function cancelSlotFade(slot) {
  if (slot.fadeRaf) { cancelAnimationFrame(slot.fadeRaf); slot.fadeRaf = null; }
}

function setSlotGain(slot, value) {
  cancelSlotFade(slot);
  slot.el.volume = Math.max(0, Math.min(1, value));
}

function rampSlotGain(slot, targetValue, durationMs, onComplete) {
  cancelSlotFade(slot);
  const clampedTarget = Math.max(0, Math.min(1, targetValue));
  const startVol = slot.el.volume;
  const startTime = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - startTime) / durationMs);
    slot.el.volume = startVol + (clampedTarget - startVol) * t;
    if (t < 1) slot.fadeRaf = requestAnimationFrame(step);
    else { slot.fadeRaf = null; if (onComplete) onComplete(); }
  };
  slot.fadeRaf = requestAnimationFrame(step);
}

function stopAllMusicImmediate() {
  for (const key of ["A", "B"]) {
    const slot = state.audio.slots[key];
    setSlotGain(slot, 0);
    slot.el.pause();
    if (slot.isStream) { slot.el.removeAttribute("src"); slot.el.load(); }
  }
}

function playSfx(key) {
  if (state.audio.muted) return;
  const src = getSfxSrc(key);
  if (!src) return;
  const fallback = AUDIO_URLS.sfx[key];
  const el = new Audio(encodeAssetUrl(src));
  el.volume = state.audio.sfxVol;
  if (fallback && fallback !== src) {
    el.addEventListener("error", () => {
      const retry = new Audio(encodeAssetUrl(fallback));
      retry.volume = state.audio.sfxVol;
      retry.play().catch(() => {});
    }, { once: true });
  }
  el.play().catch(() => {});
}

function setMusicPhase(phase, { force = false } = {}) {
  if (!force && state.audio.currentPhase === phase) return;
  state.audio.currentPhase = phase;
  if (state.audio.muted) return;
  const entry = getMusicEntry(phase);
  if (!entry) return;

  const prevName = state.audio.activeSlot;
  const nextName = prevName === "A" ? "B" : "A";
  const prevSlot = state.audio.slots[prevName];
  const nextSlot = state.audio.slots[nextName];
  state.audio.activeSlot = nextName;

  const isStream = typeof entry === "object" && entry.type === "stream";
  const primarySrc = encodeAssetUrl(typeof entry === "string" ? entry : entry.src);
  const fallbackSrc = encodeAssetUrl((typeof entry === "object" && entry.fallback) || AUDIO_URLS.music.lobby);

  nextSlot.isStream = isStream;
  nextSlot.el.loop = !isStream;
  setSlotGain(nextSlot, 0);

  const startPlayback = (srcToUse, triedFallback) => {
    nextSlot.el.onerror = null;
    nextSlot.el.addEventListener("error", () => {
      if (!triedFallback && fallbackSrc && fallbackSrc !== srcToUse) startPlayback(fallbackSrc, true);
    }, { once: true });
    nextSlot.el.src = srcToUse;
    nextSlot.el.load();
    nextSlot.el.play().then(() => rampSlotGain(nextSlot, state.audio.musicVol, CROSSFADE_MS)).catch(() => {
      if (!triedFallback && fallbackSrc && fallbackSrc !== srcToUse) startPlayback(fallbackSrc, true);
    });
  };
  startPlayback(primarySrc, false);

  if (!prevSlot.el.paused) {
    rampSlotGain(prevSlot, 0, CROSSFADE_MS, () => {
      prevSlot.el.pause();
      if (prevSlot.isStream) { prevSlot.el.removeAttribute("src"); prevSlot.el.load(); }
    });
  }
}

function applyMusicVolume() {
  if (state.audio.muted) return;
  setSlotGain(state.audio.slots[state.audio.activeSlot], state.audio.musicVol);
}

async function initFirebase() {
  try {
    const app = initializeApp(FIREBASE_CONFIG);
    const auth = getAuth(app);
    const cred = await signInAnonymously(auth);
    state.uid = cred.user.uid;
    state.db = getDatabase(app);
    state.online = true;
    logDiag("auth ok", state.uid);
  } catch (err) {
    state.uid = `local-${crypto.randomUUID().slice(0, 8)}`;
    state.online = false;
    logDiag("auth fallback local", err?.code || err?.message || "offline");
  }
}

function getInviteUrl(code) {
  const url = new URL(window.location.href);
  url.searchParams.set("room", code);
  return url.toString();
}

function readInviteCodeFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const code = (params.get("room") || "").trim().toUpperCase();
  if (/^[A-Z0-9]{4}$/.test(code)) {
    state.inviteCodeFromUrl = code;
    $("join-code").value = code;
  }
}

function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function pickRandomPhoto(excludePath = null) {
  const photos = state.manifest?.photos || [];
  if (!photos.length) return "";
  if (photos.length === 1) return photos[0];
  let candidate = photos[Math.floor(Math.random() * photos.length)];
  let guard = 0;
  while (candidate === excludePath && guard < 12) {
    candidate = photos[Math.floor(Math.random() * photos.length)];
    guard++;
  }
  return candidate;
}

function drawFittedMemeText(ctx, text, box) {
  const maxWidth = box.width - box.padX * 2;
  const maxHeight = box.height - box.padY * 2;
  const minSize = 14;
  const maxSize = 96;
  const clean = (text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return;

  const wrapLines = (size) => {
    ctx.font = `900 ${size}px Impact, "Anton", sans-serif`;
    const paragraphs = clean.split("\n");
    const lines = [];
    for (const para of paragraphs) {
      if (!para.trim()) { lines.push(""); continue; }
      const words = para.trim().split(/\s+/);
      let current = "";
      for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) current = test;
        else {
          if (current) lines.push(current);
          if (ctx.measureText(word).width <= maxWidth) current = word;
          else {
            let chunk = "";
            for (const ch of word) {
              const nextChunk = chunk + ch;
              if (ctx.measureText(nextChunk).width <= maxWidth) chunk = nextChunk;
              else { if (chunk) lines.push(chunk); chunk = ch; }
            }
            current = chunk;
          }
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  };

  let bestSize = minSize, bestLines = wrapLines(minSize), bestLineHeight = minSize * 1.08;
  let lo = minSize, hi = maxSize;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const lines = wrapLines(mid);
    const lineHeight = mid * 1.08;
    const totalHeight = lines.length * lineHeight;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 0);
    if (totalHeight <= maxHeight && widest <= maxWidth) { bestSize = mid; bestLines = lines; bestLineHeight = lineHeight; lo = mid + 1; }
    else hi = mid - 1;
  }

  ctx.font = `900 ${bestSize}px Impact, "Anton", sans-serif`;
  ctx.fillStyle = "#0c0d10";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const totalHeight = bestLines.length * bestLineHeight;
  let y = box.y + (box.height - totalHeight) / 2 + bestLineHeight / 2;
  for (const line of bestLines) { ctx.fillText(line, box.x + box.width / 2, y); y += bestLineHeight; }
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = encodeAssetUrl(src);
  });
}

async function renderMemeToCanvas(canvas, text, photoPath, seqKey = null) {
  const token = seqKey ? ++state.renderSeq[seqKey] : 0;
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const topHeight = Math.round(size * 0.2);
  const photoHeight = size - topHeight;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  if (photoPath) {
    const img = await loadImage(photoPath);
    if (seqKey && token !== state.renderSeq[seqKey]) return;
    if (img) ctx.drawImage(img, 0, topHeight, size, photoHeight);
    else { ctx.fillStyle = "#e7e4dc"; ctx.fillRect(0, topHeight, size, photoHeight); }
  }
  ctx.fillStyle = "#0c0d10";
  ctx.fillRect(0, topHeight - 3, size, 3);
  drawFittedMemeText(ctx, text, { x: 0, y: 0, width: size, height: topHeight, padX: 16, padY: 12 });
}

function renderAvatarGrid() {
  const avatars = state.manifest?.avatars?.length ? state.manifest.avatars : [DEFAULT_AVATAR];
  if (!avatars.includes(state.profile.avatar)) state.profile.avatar = avatars[0];
  const grid = $("avatar-grid");
  grid.innerHTML = "";
  for (const src of avatars) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `avatar-option ${state.profile.avatar === src ? "selected" : ""}`;
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(src); img.alt = "Avatar";
    btn.appendChild(img);
    btn.addEventListener("click", () => { state.profile.avatar = src; renderAvatarGrid(); });
    grid.appendChild(btn);
  }
}

function roomRef(path = "") {
  return ref(state.db, `rooms/${state.roomCode}${path ? `/${path}` : ""}`);
}

async function createRoom() {
  $("home-status").textContent = "";
  const code = randomCode();
  state.roomCode = code;
  state.isHost = true;
  if (state.online) {
    await set(roomRef("meta"), { hostId: state.uid, phase: "lobby", round: 0, endsAt: 0, voteIndex: 0, voteEndsAt: 0 });
  } else {
    state.roomData = { meta: { hostId: state.uid, phase: "lobby", round: 0, endsAt: 0, voteIndex: 0, voteEndsAt: 0 }, players: {}, submissions: {}, votes: {}, chat: {} };
  }
  logDiag("room created", code);
  showScreen("profile");
}

async function joinRoom(code) {
  const clean = (code || "").trim().toUpperCase();
  if (clean.length !== 4) { $("home-status").textContent = "Code à 4 caractères requis."; return false; }
  if (state.online) {
    try {
      const snap = await get(ref(state.db, `rooms/${clean}/meta`));
      if (!snap.exists()) { $("home-status").textContent = "Salon introuvable."; return false; }
      state.isHost = snap.val().hostId === state.uid;
    } catch (err) {
      $("home-status").textContent = `Accès refusé (${err?.code || "RTDB"})`;
      return false;
    }
  } else state.isHost = true;
  $("home-status").textContent = "";
  state.roomCode = clean;
  logDiag("room joined", clean);
  showScreen("profile");
  return true;
}

async function enterLobby() {
  const name = ($("player-name").value || "").trim() || "Joueur";
  state.profile.name = name;
  $("room-badge").textContent = state.roomCode;
  $("room-badge").classList.remove("hidden");
  $("lobby-code").textContent = state.roomCode;
  $("lobby-mode").textContent = state.online ? "En ligne" : "Mode démo local";

  if (state.online) {
    const pRef = roomRef(`players/${state.uid}`);
    await set(pRef, { name: state.profile.name, avatar: state.profile.avatar, score: 0, likes: 0, ntm: 0 });
    onDisconnect(pRef).remove();
    playSfx("join");
    subscribeRoom();
  } else {
    state.roomData.players[state.uid] = { name: state.profile.name, avatar: state.profile.avatar, score: 0, likes: 0, ntm: 0 };
    playSfx("join");
    syncRoomState();
  }
  showScreen("lobby");
}

function clearRoomSubscriptions() {
  for (const unsub of state.roomUnsubs) {
    try { unsub(); } catch {}
  }
  state.roomUnsubs = [];
}

function subscribeRoom() {
  clearRoomSubscriptions();

  const onErr = (branch) => (err) => {
    logDiag(`listener ${branch} error`, err?.code || err?.message);
    if (branch === "chat") $("chat-status").textContent = `Lecture tchat refusée (${err?.code || "RTDB"})`;
  };

  state.roomUnsubs.push(
    onValue(roomRef("meta"), (snap) => {
      state.roomData.meta = snap.val() || {};
      syncRoomState();
    }, onErr("meta")),
    onValue(roomRef("players"), (snap) => {
      state.roomData.players = snap.val() || {};
      syncRoomState();
    }, onErr("players")),
    onValue(roomRef("submissions"), (snap) => {
      state.roomData.submissions = snap.val() || {};
      syncRoomState();
    }, onErr("submissions")),
    onValue(roomRef("votes"), (snap) => {
      state.roomData.votes = snap.val() || {};
      syncRoomState();
    }, onErr("votes")),
    onValue(roomRef("chat"), (snap) => {
      state.roomData.chat = snap.val() || {};
      renderChat(state.roomData);
    }, onErr("chat"))
  );
}

function comparePlayers(a, b) {
  const sa = a[1].score || 0, sb = b[1].score || 0;
  if (sb !== sa) return sb - sa;
  const la = a[1].likes || 0, lb = b[1].likes || 0;
  if (lb !== la) return lb - la;
  return (a[1].ntm || 0) - (b[1].ntm || 0);
}

function allPlayersSubmitted(data, roundNum) {
  const playerIds = Object.keys(data.players || {});
  if (!playerIds.length) return false;
  const subs = data.submissions?.[roundNum] || {};
  return playerIds.every((pid) => Boolean(subs[pid]));
}

function getRoundSubmissionEntries(data, roundNum) {
  return Object.entries(data?.submissions?.[roundNum] || {}).sort(
    (a, b) => (a[1]?.submittedAt || 0) - (b[1]?.submittedAt || 0)
  );
}

function hasVotedForTarget(roundVotes, voterId, targetId) {
  const v = roundVotes?.[voterId]?.[targetId];
  return v !== undefined && v !== null;
}

function allEligibleVotedForTarget(data, roundNum, authorId) {
  const eligibleIds = Object.keys(data.players || {}).filter((id) => id !== authorId);
  if (!eligibleIds.length) return false;
  const roundVotes = data.votes?.[roundNum] || {};
  return eligibleIds.every((pid) => hasVotedForTarget(roundVotes, pid, authorId));
}

function renderLiveLeaderboard(data) {
  const list = $("live-leaderboard");
  if (!list) return;
  list.innerHTML = "";
  const meta = data.meta || {};
  const phase = meta.phase || "lobby";
  const roundNum = meta.round || 1;
  const entries = getRoundSubmissionEntries(data, roundNum);
  const currentAuthorId = phase === "vote" && entries[meta.voteIndex || 0] ? entries[meta.voteIndex || 0][0] : null;
  const roundVotes = data.votes?.[roundNum] || {};

  for (const [uid, p] of Object.entries(data.players || {}).sort(comparePlayers)) {
    const li = document.createElement("li");
    li.className = "live-rank-item";
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const metaBox = document.createElement("div");
    metaBox.className = "live-player-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "live-player-name"; nameEl.textContent = p.name || "Joueur";
    metaBox.appendChild(nameEl);

    if (phase === "vote" && currentAuthorId) {
      const badge = document.createElement("span");
      if (uid === currentAuthorId) { badge.className = "vote-state-badge vote-state--author"; badge.textContent = "AUTEUR"; }
      else {
        const voted = hasVotedForTarget(roundVotes, uid, currentAuthorId);
        badge.className = `vote-state-badge ${voted ? "vote-state--done" : "vote-state--wait"}`;
        badge.textContent = voted ? "A VOTÉ" : "EN ATTENTE";
      }
      metaBox.appendChild(badge);
    } else if (phase === "round") {
      const submitted = Boolean(data.submissions?.[roundNum]?.[uid]);
      const badge = document.createElement("span");
      badge.className = `vote-state-badge ${submitted ? "vote-state--done" : "vote-state--wait"}`;
      badge.textContent = submitted ? "PRÊT" : "ÉCRIT...";
      metaBox.appendChild(badge);
    }

    const scoreEl = document.createElement("span");
    scoreEl.className = "live-score"; scoreEl.textContent = String(p.score || 0);
    li.append(img, metaBox, scoreEl);
    list.appendChild(li);
  }
}

function renderChat(data) {
  const list = $("chat-messages");
  if (!list) return;
  const rawChat = data?.chat && typeof data.chat === "object" ? data.chat : {};
  const msgs = Object.entries(rawChat)
    .map(([id, m]) => ({ id, ...(m || {}) }))
    .filter((m) => typeof m.text === "string" && m.text.trim().length > 0)
    .sort((a, b) => (a.ts || 0) - (b.ts || 0) || a.id.localeCompare(b.id))
    .slice(-MAX_CHAT_MESSAGES);
  const shouldStickBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.innerHTML = "";
  for (const m of msgs) {
    const li = document.createElement("li");
    li.className = "chat-msg";
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(m.avatar || DEFAULT_AVATAR); img.alt = "";
    const bodyWrap = document.createElement("div");
    const authorEl = document.createElement("span");
    authorEl.className = "chat-author"; authorEl.textContent = `${m.name || "Joueur"}: `;
    const textEl = document.createElement("span");
    textEl.className = "chat-body"; textEl.textContent = m.text;
    bodyWrap.append(authorEl, textEl);
    li.append(img, bodyWrap);
    list.appendChild(li);
  }
  if (shouldStickBottom) list.scrollTop = list.scrollHeight;
}

function appendLocalChatMessage(payload) {
  state.roomData.chat = state.roomData.chat || {};
  state.roomData.chat[`local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`] = payload;
  renderChat(state.roomData);
}

async function sendChatMessage(text) {
  const clean = (text || "").trim().slice(0, 160);
  if (!clean) return;
  $("chat-status").textContent = "";
  const payload = { uid: state.uid || "anon", name: state.profile.name || "Joueur", avatar: state.profile.avatar || DEFAULT_AVATAR, text: clean, ts: Date.now() };
  if (state.online && state.db && state.roomCode) {
    try {
      await push(roomRef("chat"), payload);
      return;
    } catch (err) {
      logDiag("chat push failed", err?.code || err?.message);
      $("chat-status").textContent = `Envoi RTDB refusé (${err?.code || "erreur"}) — repli local.`;
      state.online = false;
    }
  }
  appendLocalChatMessage(payload);
}

function syncRoomState() {
  const data = state.roomData;
  const meta = data.meta || {};
  state.isHost = meta.hostId === state.uid;
  const players = data.players || {};

  const list = $("player-list");
  list.innerHTML = "";
  for (const [, p] of Object.entries(players)) {
    const li = document.createElement("li");
    li.className = "player-chip";
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const span = document.createElement("span"); span.textContent = p.name || "Joueur";
    li.append(img, span);
    list.appendChild(li);
  }

  $("btn-start-game").classList.toggle("hidden", !state.isHost);
  $("btn-close-room").classList.toggle("hidden", !state.isHost);

  const phase = meta.phase || "lobby";
  const roundNum = meta.round || 1;
  const voteIndex = Number(meta.voteIndex) || 0;

  renderLiveLeaderboard(data);

  if (phase === "round" && state.isHost && allPlayersSubmitted(data, roundNum)) {
    const key = `to-vote-${roundNum}`;
    if (state.transitioningKey !== key) {
      state.transitioningKey = key;
      clearInterval(state.timerInterval);
      moveToVote(roundNum).catch(() => { state.transitioningKey = ""; });
    }
    return;
  }

  if (phase === "vote" && state.isHost) {
    const entries = getRoundSubmissionEntries(data, roundNum);
    if (entries[voteIndex]) {
      const currentAuthorId = entries[voteIndex][0];
      if (allEligibleVotedForTarget(data, roundNum, currentAuthorId)) {
        const key = `vote-next-${roundNum}-${voteIndex}`;
        if (state.transitioningKey !== key) {
          state.transitioningKey = key;
          clearInterval(state.voteTimerInterval);
          advanceVoteStep(roundNum, voteIndex, entries.length).catch(() => { state.transitioningKey = ""; });
        }
        return;
      }
    }
  }

  if (phase === "lobby") {
    state.transitioningKey = "";
    state.gameStartFxPlayed = false;
    setDrawer(null);
    clearInterval(state.timerInterval);
    clearInterval(state.voteTimerInterval);
    setMusicPhase("lobby");
    showScreen("lobby");
  } else if (phase === "round") {
    clearInterval(state.voteTimerInterval);
    setMusicPhase("round");
    $("view-round").classList.remove("hidden");
    $("view-vote").classList.add("hidden");
    showScreen("ingame");
    if (!state.gameStartFxPlayed) {
      state.gameStartFxPlayed = true;
      triggerStageFx("start", `MANCHE ${roundNum} — C'EST PARTI`);
    }
    setupRound(roundNum, meta.endsAt || Date.now() + ROUND_SECONDS * 1000);
  } else if (phase === "vote") {
    clearInterval(state.timerInterval);
    setMusicPhase("vote");
    $("view-round").classList.add("hidden");
    $("view-vote").classList.remove("hidden");
    showScreen("ingame");
    const voteKey = `${roundNum}-${voteIndex}`;
    if (state.lastVoteKeySeen && state.lastVoteKeySeen !== voteKey && voteIndex > 0) {
      triggerStageFx("goofy", "BOING ! SUIVANT");
    }
    state.lastVoteKeySeen = voteKey;
    setupVote(roundNum, voteIndex, meta.voteEndsAt || Date.now() + VOTE_SECONDS * 1000);
  } else if (phase === "podium") {
    state.transitioningKey = "";
    setDrawer(null);
    clearInterval(state.timerInterval);
    clearInterval(state.voteTimerInterval);
    setMusicPhase("podium");
    playSfx("podium");
    renderPodium();
    showScreen("podium");
  }
}

async function startRound(roundNum) {
  state.transitioningKey = "";
  state.lastVoteKeySeen = "";
  const endsAt = Date.now() + ROUND_SECONDS * 1000;
  if (state.online) {
    await update(roomRef("meta"), { phase: "round", round: roundNum, endsAt, voteIndex: 0, voteEndsAt: 0 });
  } else {
    state.roomData.meta = { ...state.roomData.meta, phase: "round", round: roundNum, endsAt, voteIndex: 0, voteEndsAt: 0 };
    syncRoomState();
  }
}

function setupRound(roundNum, endsAt) {
  if (state.lastRoundSeen !== roundNum) {
    state.lastRoundSeen = roundNum;
    state.submittedRound = 0;
    state.rerollsLeft = MAX_REROLLS;
    state.roundPhoto = pickRandomPhoto();
    state.countdownPlayed = false;
    $("meme-text").value = "";
    $("btn-reroll").disabled = false;
    $("btn-submit-meme").disabled = false;
    $("round-status").textContent = "";
  }
  $("btn-submit-meme").disabled = state.submittedRound === roundNum;
  $("round-label").textContent = `MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");

  clearInterval(state.timerInterval);
  const clock = $("round-timer");
  const updateClock = async () => {
    const rem = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    clock.textContent = `${rem}s`;
    clock.classList.toggle("hud-clock--urgent", rem <= 10 && rem > 0);
    if (rem <= 10 && rem > 0 && !state.countdownPlayed) { state.countdownPlayed = true; playSfx("countdown"); }
    if (rem === 0) {
      clearInterval(state.timerInterval);
      clock.classList.remove("hud-clock--urgent");
      const key = `to-vote-${roundNum}`;
      if (state.isHost && state.transitioningKey !== key) { state.transitioningKey = key; await moveToVote(roundNum); }
    }
  };
  updateClock();
  state.timerInterval = window.setInterval(updateClock, 250);
}

async function rerollPhoto() {
  if (state.rerollsLeft <= 0) return;
  state.rerollsLeft -= 1;
  state.roundPhoto = pickRandomPhoto(state.roundPhoto);
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  if (state.rerollsLeft === 0) $("btn-reroll").disabled = true;
  playSfx("reroll");
  const box = $("round-canvas-box");
  if (box) { box.classList.remove("meme-box--reroll"); void box.offsetWidth; box.classList.add("meme-box--reroll"); }
  await renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");
}

async function submitMeme() {
  const round = state.roomData?.meta?.round || 1;
  const payload = { photo: state.roundPhoto, text: ($("meme-text").value || "").trim().slice(0, 220), submittedAt: Date.now() };
  if (state.online) await set(roomRef(`submissions/${round}/${state.uid}`), payload);
  else {
    state.roomData.submissions[round] = state.roomData.submissions[round] || {};
    state.roomData.submissions[round][state.uid] = payload;
  }
  state.submittedRound = round;
  playSfx("submit");
  $("btn-submit-meme").disabled = true;
  $("round-status").textContent = "Mème validé.";
  if (!state.online) syncRoomState();
}

async function moveToVote(roundNum) {
  const voteEndsAt = Date.now() + VOTE_SECONDS * 1000;
  if (state.online) {
    await update(roomRef("meta"), { phase: "vote", round: roundNum, voteIndex: 0, voteEndsAt });
    state.transitioningKey = "";
  } else {
    state.roomData.meta = { ...state.roomData.meta, phase: "vote", round: roundNum, voteIndex: 0, voteEndsAt };
    state.transitioningKey = "";
    syncRoomState();
  }
}

function setupVote(roundNum, voteIndex, voteEndsAt) {
  const entries = getRoundSubmissionEntries(state.roomData, roundNum);
  const safeIndex = Math.min(Math.max(0, voteIndex), Math.max(0, entries.length - 1));
  $("vote-round-label").textContent = `VOTE — MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("vote-progress").textContent = `${entries.length ? safeIndex + 1 : 0} / ${entries.length}`;

  clearInterval(state.voteTimerInterval);
  const clock = $("vote-timer");
  const updateVoteClock = async () => {
    const rem = Math.max(0, Math.ceil((voteEndsAt - Date.now()) / 1000));
    clock.textContent = `${rem}s`;
    clock.classList.toggle("hud-clock--urgent", rem <= 10 && rem > 0);
    if (rem === 0) {
      clearInterval(state.voteTimerInterval);
      clock.classList.remove("hud-clock--urgent");
      const key = `vote-timeout-${roundNum}`;
      if (state.isHost && state.transitioningKey !== key) { state.transitioningKey = key; await advanceFromVote(); }
    }
  };
  updateVoteClock();
  state.voteTimerInterval = window.setInterval(updateVoteClock, 250);

  if (!entries.length) {
    $("vote-author").textContent = "Aucun mème soumis.";
    $("btn-vote-like").disabled = true; $("btn-vote-mid").disabled = true; $("btn-vote-ntm").disabled = true;
    return;
  }

  const [authorId, meme] = entries[safeIndex];
  const author = state.roomData?.players?.[authorId] || { name: "Joueur", avatar: DEFAULT_AVATAR };
  const authorBox = $("vote-author");
  authorBox.innerHTML = "";
  const img = document.createElement("img");
  img.className = "avatar-img"; img.src = encodeAssetUrl(author.avatar || DEFAULT_AVATAR); img.alt = "";
  const span = document.createElement("span"); span.textContent = author.name || "Joueur";
  authorBox.append(img, span);
  renderMemeToCanvas($("vote-canvas"), meme.text, meme.photo, "vote");

  const isSelf = authorId === state.uid;
  const alreadyVoted = hasVotedForTarget(state.roomData?.votes?.[roundNum], state.uid, authorId);
  $("btn-vote-like").disabled = isSelf || alreadyVoted;
  $("btn-vote-mid").disabled = isSelf || alreadyVoted;
  $("btn-vote-ntm").disabled = isSelf || alreadyVoted;
  $("vote-status").textContent = isSelf ? "Tu ne peux pas voter pour ton propre mème." : alreadyVoted ? "Vote enregistré, en attente des autres..." : "";
}

async function castVote(value, sfxKey, animKind) {
  const meta = state.roomData?.meta || {};
  const round = meta.round || 1;
  const voteIndex = Number(meta.voteIndex) || 0;
  const entries = getRoundSubmissionEntries(state.roomData, round);
  if (!entries[voteIndex]) return;
  const [targetId] = entries[voteIndex];
  if (!targetId || targetId === state.uid) return;

  if (state.online) {
    try {
      await set(roomRef(`votes/${round}/${state.uid}/${targetId}`), value);
    } catch (err) {
      logDiag("vote set failed", err?.code || err?.message);
      $("vote-status").textContent = `Vote refusé (${err?.code || "RTDB"})`;
      return;
    }
  } else {
    state.roomData.votes[round] = state.roomData.votes[round] || {};
    state.roomData.votes[round][state.uid] = state.roomData.votes[round][state.uid] || {};
    state.roomData.votes[round][state.uid][targetId] = value;
    await recomputeScores();
    syncRoomState();
  }

  playSfx(sfxKey);
  triggerVoteStageAnim(animKind);
  $("btn-vote-like").disabled = true; $("btn-vote-mid").disabled = true; $("btn-vote-ntm").disabled = true;
  $("vote-status").textContent = "Vote enregistré.";
}

async function advanceVoteStep(roundNum, currentIndex, totalEntries) {
  await recomputeScores();
  if (currentIndex + 1 < totalEntries) {
    const nextIndex = currentIndex + 1;
    const nextEndsAt = Date.now() + VOTE_SECONDS * 1000;
    if (state.online) {
      await update(roomRef("meta"), { voteIndex: nextIndex, voteEndsAt: nextEndsAt });
      state.transitioningKey = "";
    } else {
      state.roomData.meta.voteIndex = nextIndex;
      state.roomData.meta.voteEndsAt = nextEndsAt;
      state.transitioningKey = "";
      syncRoomState();
    }
  } else await advanceFromVote();
}

async function advanceFromVote() {
  clearInterval(state.voteTimerInterval);
  const round = state.roomData?.meta?.round || 1;
  await recomputeScores();
  if (round < TOTAL_ROUNDS) await startRound(round + 1);
  else if (state.online) { await update(roomRef("meta"), { phase: "podium" }); state.transitioningKey = ""; }
  else { state.roomData.meta.phase = "podium"; state.transitioningKey = ""; syncRoomState(); }
}

async function recomputeScores() {
  const players = state.roomData?.players || {};
  const totals = {};
  for (const id of Object.keys(players)) totals[id] = { score: 0, likes: 0, ntm: 0 };
  for (const roundVotes of Object.values(state.roomData?.votes || {})) {
    for (const targets of Object.values(roundVotes || {})) {
      for (const [targetId, rawVal] of Object.entries(targets || {})) {
        if (!totals[targetId] || rawVal === undefined || rawVal === null) continue;
        const val = Number(rawVal);
        if (Number.isNaN(val)) continue;
        totals[targetId].score += val;
        if (val === POINTS.like) totals[targetId].likes += 1;
        if (val === POINTS.ntm) totals[targetId].ntm += 1;
      }
    }
  }
  if (state.online) {
    const updates = {};
    for (const [id, stats] of Object.entries(totals)) {
      updates[`players/${id}/score`] = stats.score;
      updates[`players/${id}/likes`] = stats.likes;
      updates[`players/${id}/ntm`] = stats.ntm;
    }
    await update(roomRef(), updates);
  } else {
    for (const [id, stats] of Object.entries(totals)) if (players[id]) Object.assign(players[id], stats);
  }
}

async function renderPodium() {
  const players = Object.entries(state.roomData?.players || {}).sort(comparePlayers);
  const top3 = $("podium-top3");
  top3.innerHTML = "";
  players.slice(0, 3).forEach(([, p], idx) => {
    const div = document.createElement("div");
    div.className = `podium-tile ${idx === 0 ? "rank-1" : ""}`;
    div.style.animationDelay = `${idx * 90}ms`;
    const badge = document.createElement("div"); badge.className = "hud-pill"; badge.textContent = `#${idx + 1}`;
    const img = document.createElement("img"); img.className = "avatar-img"; img.style.cssText = "width:74px;height:74px;margin:12px auto;"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const name = document.createElement("div"); const strong = document.createElement("strong"); strong.textContent = p.name || "Joueur"; name.appendChild(strong);
    const score = document.createElement("div"); score.textContent = `${p.score || 0} pts (${p.likes || 0} likes / ${p.ntm || 0} ntm)`;
    div.append(badge, img, name, score);
    top3.appendChild(div);
  });

  const lb = $("leaderboard");
  lb.innerHTML = "";
  for (const [, p] of players) {
    const li = document.createElement("li"); li.textContent = `${p.name || "Joueur"} — ${p.score || 0} pts`; lb.appendChild(li);
  }

  const gallery = $("gallery-exports");
  gallery.innerHTML = "";
  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = 1080; tempCanvas.height = 1080;
  for (const [roundKey, roundSubs] of Object.entries(state.roomData?.submissions || {})) {
    for (const [authorId, meme] of Object.entries(roundSubs || {})) {
      const author = state.roomData?.players?.[authorId] || { name: "Joueur" };
      await renderMemeToCanvas(tempCanvas, meme.text, meme.photo);
      const dataUrl = tempCanvas.toDataURL("image/png");
      const slug = (author.name || "joueur").toLowerCase().replace(/[^a-z0-9]+/g, "-") || "joueur";
      const filename = `sacre-meme-m${String(roundKey).padStart(2, "0")}-${slug}.png`;
      const item = document.createElement("div"); item.className = "export-card";
      const img = document.createElement("img"); img.src = dataUrl; img.alt = filename;
      const link = document.createElement("a"); link.className = "btn btn-outline"; link.href = dataUrl; link.download = filename; link.textContent = "TÉLÉCHARGER";
      item.append(img, link); gallery.appendChild(item);
    }
  }
}

function bindEvents() {
  readInviteCodeFromUrl();
  $("btn-play").addEventListener("click", async () => {
    $("btn-play").disabled = true;
    $("title-status").textContent = "Chargement...";
    try { await loadManifest(); renderAvatarGrid(); } catch { $("title-status").textContent = ""; renderAvatarGrid(); }
    await initFirebase();
    $("title-screen").classList.add("hidden");
    $("app").classList.remove("hidden");
    setMusicPhase("lobby", { force: true });
    if (state.inviteCodeFromUrl) {
      const joined = await joinRoom(state.inviteCodeFromUrl);
      if (!joined) showScreen("home");
    } else showScreen("home");
  });

  $("btn-mute").addEventListener("click", () => {
    state.audio.muted = !state.audio.muted;
    $("btn-mute").textContent = state.audio.muted ? "SON : OFF" : "SON : ON";
    if (state.audio.muted) stopAllMusicImmediate();
    else setMusicPhase(state.audio.currentPhase || "lobby", { force: true });
  });
  $("vol-music").addEventListener("input", (e) => { state.audio.musicVol = Number(e.target.value) / 100; applyMusicVolume(); });
  $("vol-sfx").addEventListener("input", (e) => { state.audio.sfxVol = Number(e.target.value) / 100; });

  $("btn-create-room").addEventListener("click", createRoom);
  $("btn-join-room").addEventListener("click", () => joinRoom($("join-code").value));
  $("join-code").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoom($("join-code").value); });

  $("btn-back-home").addEventListener("click", () => showScreen("home"));
  $("btn-enter-lobby").addEventListener("click", enterLobby);

  $("btn-copy-code").addEventListener("click", async () => { await navigator.clipboard?.writeText(state.roomCode || ""); $("lobby-status").textContent = "Code copié."; });
  $("btn-share-link").addEventListener("click", async () => {
    const inviteUrl = getInviteUrl(state.roomCode || "");
    if (navigator.share) { try { await navigator.share({ title: "Sacré Meme", text: `Rejoins mon salon ${state.roomCode} sur Sacré Meme`, url: inviteUrl }); return; } catch {} }
    await navigator.clipboard?.writeText(inviteUrl);
    $("lobby-status").textContent = "Lien d'invitation copié.";
  });

  $("btn-start-game").addEventListener("click", () => startRound(1));
  $("btn-close-room").addEventListener("click", async () => {
    clearRoomSubscriptions();
    setDrawer(null); clearInterval(state.timerInterval); clearInterval(state.voteTimerInterval);
    if (state.online && state.roomCode) await remove(roomRef()).catch(() => {});
    state.roomCode = null; $("room-badge").classList.add("hidden"); showScreen("home");
  });

  $("meme-text").addEventListener("input", () => renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round"));
  $("btn-reroll").addEventListener("click", rerollPhoto);
  $("btn-submit-meme").addEventListener("click", submitMeme);

  $("btn-vote-like").addEventListener("click", () => castVote(POINTS.like, "voteLike", "like"));
  $("btn-vote-mid").addEventListener("click", () => castVote(POINTS.mid, "voteMid", "mid"));
  $("btn-vote-ntm").addEventListener("click", () => castVote(POINTS.ntm, "voteNtm", "ntm"));

  $("chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.sendingChat) return;
    const input = $("chat-input");
    const val = input.value.trim();
    if (!val) return;
    state.sendingChat = true; input.value = "";
    try { await sendChatMessage(val); } finally { state.sendingChat = false; input.focus(); }
  });

  $("fab-leaderboard").addEventListener("click", () => setDrawer(state.activeDrawer === "leaderboard" ? null : "leaderboard"));
  $("fab-chat").addEventListener("click", () => setDrawer(state.activeDrawer === "chat" ? null : "chat"));
  $("drawer-backdrop").addEventListener("click", () => setDrawer(null));
  for (const btn of document.querySelectorAll("[data-close-drawer]")) btn.addEventListener("click", () => setDrawer(null));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.activeDrawer) setDrawer(null); });

  $("btn-replay").addEventListener("click", async () => {
    state.lastRoundSeen = 0; state.submittedRound = 0; state.transitioningKey = ""; state.lastVoteKeySeen = "";
    if (state.online && state.isHost) await update(roomRef("meta"), { phase: "lobby", round: 0, endsAt: 0, voteIndex: 0, voteEndsAt: 0 });
    else showScreen("lobby");
  });
}

bindEvents();