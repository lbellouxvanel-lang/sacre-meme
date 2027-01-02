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
const REVEAL_SECONDS = 4.5;
const RECONNECT_GRACE_MS = 25000;
const HEARTBEAT_MS = 22000;
const ROOM_IDLE_TTL_MS = 1000 * 60 * 60 * 6;
const MAX_REROLLS = 10;
const CROSSFADE_MS = 900;
const MAX_CHAT_MESSAGES = 60;
const CHAT_COOLDOWN_MS = 900;
const REACTION_COOLDOWN_MS = 600;
const MAX_RTDB_PHOTO_CHARS = 350000;
const DEFAULT_AVATAR = "assets/avatars/01.webp";

const TRASH_TITLES = [
  "Déchet certifié",
  "Menace publique",
  "Bouseux d'élite",
  "Spécialiste du néant",
  "Chouchou de la cour des miracles",
  "Victime récurrente"
];

const state = {
  manifest: { photos: [], avatars: [] },
  catalogHashes: new Set(),
  uid: null,
  roomCode: null,
  isHost: false,
  online: false,
  db: null,
  catalogUnsub: null,
  roomUnsubs: [],
  roomData: { meta: {}, players: {}, kicked: {}, submissions: {}, votes: {}, chat: {}, reactions: {} },
  voteHistory: {},
  profile: { name: "", avatar: DEFAULT_AVATAR, spectatorFromRound: 0 },
  roundPhoto: null,
  rerollsLeft: MAX_REROLLS,
  lastRoundSeen: 0,
  lastVoteKeySeen: "",
  lastStageSig: "",
  lastPlayersSig: "",
  gameStartFxPlayed: false,
  submittedRound: 0,
  timerInterval: null,
  voteTimerInterval: null,
  revealTimerInterval: null,
  heartbeatInterval: null,
  countdownPlayed: false,
  transitioningKey: "",
  renderSeq: { round: 0, vote: 0, reveal: 0 },
  inviteCodeFromUrl: "",
  activeDrawer: null,
  sendingChat: false,
  lastChatAt: 0,
  lastReactionAt: 0,
  fxTimeout: null,
  sfxCache: new Map(),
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

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 2) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function setConnBadge(text, warn = false) {
  const el = $("conn-badge");
  if (!el) return;
  if (!text) { el.classList.add("hidden"); return; }
  el.textContent = text;
  el.classList.toggle("conn-chip--warn", warn);
  el.classList.remove("hidden");
}

function triggerStageFx(mode, label, durationMs = 2000) {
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
  }, durationMs);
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
        $("chat-input").scrollIntoView({ block: "nearest" });
      }, 90);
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
    if (idx >= list.length) { img.classList.add("hidden"); fallback.classList.remove("hidden"); return; }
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
  const loaded = await res.json();
  state.manifest = {
    ...loaded,
    photos: [...new Set(loaded.photos || [])],
    avatars: loaded.avatars || []
  };
  for (const p of state.manifest.photos) state.catalogHashes.add(hashString(p));
  setTitleImageWithFallback([state.manifest.titleImage, "assets/title.png", "assets/title.webp"]);
}

function subscribeCatalogPhotos() {
  if (!state.online || !state.db || state.catalogUnsub) return;
  state.catalogUnsub = onValue(ref(state.db, "catalog/photos"), (snap) => {
    const val = snap.val() || {};
    const list = state.manifest?.photos || [];
    for (const item of Object.values(val)) {
      if (!item?.src) continue;
      const h = item.hash || hashString(item.src);
      if (!state.catalogHashes.has(h)) {
        state.catalogHashes.add(h);
        list.push(item.src);
      }
    }
    state.manifest.photos = list;
  }, () => {});
}

function compressFileToDataUrl(file, maxSide = 720, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("Image invalide"));
      img.src = String(reader.result || "");
    };
    reader.onerror = () => reject(new Error("Lecture impossible"));
    reader.readAsDataURL(file);
  });
}

async function addPhotosToProject(fileList) {
  const files = [...(fileList || [])].slice(0, 6);
  if (!files.length) return;
  const statusEl = $("photo-upload-status");
  let added = 0;

  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    try {
      const dataUrl = await compressFileToDataUrl(file);
      if (dataUrl.length > MAX_RTDB_PHOTO_CHARS) {
        statusEl.textContent = `${file.name} trop lourd même compressé.`;
        continue;
      }
      const h = hashString(dataUrl);
      if (state.catalogHashes.has(h)) continue;
      state.catalogHashes.add(h);

      if (state.online && state.db) {
        await push(ref(state.db, "catalog/photos"), {
          src: dataUrl,
          hash: h,
          addedBy: state.uid || "local",
          createdAt: Date.now()
        });
      }
      state.manifest.photos.push(dataUrl);
      added += 1;
    } catch (err) {
      statusEl.textContent = `Échec import (${err?.code || err?.message || "erreur"}).`;
    }
  }

  if (added > 0) {
    statusEl.textContent = `${added} photo(s) ajoutée(s) au projet.`;
    if (!state.roundPhoto) state.roundPhoto = pickRandomPhoto();
    renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");
  }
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

function preloadRemoteAudio() {
  for (const key of Object.keys(AUDIO_URLS.sfx)) {
    const src = getSfxSrc(key);
    if (!src || state.sfxCache.has(key)) continue;
    const audio = new Audio();
    audio.preload = "auto";
    audio.src = encodeAssetUrl(src);
    state.sfxCache.set(key, audio);
  }
  for (const phase of ["lobby", "vote", "podium"]) {
    const entry = getMusicEntry(phase);
    const src = typeof entry === "string" ? entry : entry?.src;
    if (!src) continue;
    const probe = new Audio();
    probe.preload = "metadata";
    probe.src = encodeAssetUrl(src);
  }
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
  const base = state.sfxCache.get(key);
  const el = base ? base.cloneNode(true) : new Audio(encodeAssetUrl(src));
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
    setConnBadge("EN LIGNE", false);
    subscribeCatalogPhotos();
    logDiag("auth ok", state.uid);
  } catch (err) {
    state.uid = `local-${crypto.randomUUID().slice(0, 8)}`;
    state.online = false;
    setConnBadge("LOCAL", true);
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
    else {
      ctx.fillStyle = "#23103A";
      ctx.fillRect(0, topHeight, size, photoHeight);
      ctx.fillStyle = "#F2B01E";
      ctx.font = '800 42px "Big Shoulders Display", Impact, sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("IMAGE INDISPONIBLE — RELIQUE", size / 2, topHeight + photoHeight / 2);
    }
  }
  ctx.fillStyle = "#0c0d10";
  ctx.fillRect(0, topHeight - 3, size, 3);
  drawFittedMemeText(ctx, text, { x: 0, y: 0, width: size, height: topHeight, padX: 16, padY: 12 });
}

async function buildCompositeExportDataUrl(meme, authorName, roundKey) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1220;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#1C0D2E";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const memeCanvas = document.createElement("canvas");
  memeCanvas.width = 1080;
  memeCanvas.height = 1080;
  await renderMemeToCanvas(memeCanvas, meme.text, meme.photo);
  ctx.drawImage(memeCanvas, 0, 0);

  ctx.fillStyle = "#23103A";
  ctx.fillRect(0, 1080, 1080, 140);
  ctx.fillStyle = "#F2B01E";
  ctx.fillRect(0, 1080, 1080, 6);

  ctx.fillStyle = "#F5F2EB";
  ctx.font = '800 44px "Big Shoulders Display", Impact, sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`MANCHE ${String(roundKey).padStart(2, "0")} — ${authorName || "Joueur"}`, 36, 1152);

  ctx.fillStyle = "#E5DEC9";
  ctx.font = '700 28px Montserrat, sans-serif';
  ctx.textAlign = "right";
  ctx.fillText("SACRÉ MEME", 1044, 1152);

  return canvas.toDataURL("image/png");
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
  const now = Date.now();
  if (state.online) {
    await set(roomRef("meta"), {
      hostId: state.uid, phase: "lobby", round: 0, endsAt: 0,
      voteIndex: 0, voteEndsAt: 0, revealEndsAt: 0, updatedAt: now
    });
  } else {
    state.roomData = {
      meta: { hostId: state.uid, phase: "lobby", round: 0, endsAt: 0, voteIndex: 0, voteEndsAt: 0, revealEndsAt: 0, updatedAt: now },
      players: {}, kicked: {}, submissions: {}, votes: {}, chat: {}, reactions: {}
    };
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
      const meta = snap.val();
      if (meta.phase === "archived") { $("home-status").textContent = "Salon archivé."; return false; }
      if (meta.updatedAt && Date.now() - meta.updatedAt > ROOM_IDLE_TTL_MS) {
        $("home-status").textContent = "Salon expiré.";
        return false;
      }
      const kickedSnap = await get(ref(state.db, `rooms/${clean}/kicked/${state.uid}`));
      if (kickedSnap.exists() && kickedSnap.val()) {
        $("home-status").textContent = "Tu as été expulsé de ce salon.";
        return false;
      }
      state.isHost = meta.hostId === state.uid;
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

function startHeartbeat() {
  clearInterval(state.heartbeatInterval);
  if (!state.online || !state.roomCode) return;
  state.heartbeatInterval = window.setInterval(async () => {
    if (!state.online || !state.roomCode || document.hidden) return;
    try {
      await update(roomRef(`players/${state.uid}`), { lastSeen: Date.now(), disconnectedAt: null });
    } catch {}
  }, HEARTBEAT_MS);
}

async function enterLobby() {
  const name = ($("player-name").value || "").trim() || "Joueur";
  state.profile.name = name;
  $("room-badge").textContent = state.roomCode;
  $("room-badge").classList.remove("hidden");
  $("lobby-code").textContent = state.roomCode;
  $("lobby-mode").textContent = state.online ? "En ligne" : "Mode démo local";

  if (state.online) {
    const metaSnap = await get(roomRef("meta"));
    const meta = metaSnap.val() || {};
    const spectatorFromRound = (meta.phase && meta.phase !== "lobby") ? (meta.round || 1) : 0;
    state.profile.spectatorFromRound = spectatorFromRound;

    const pRef = roomRef(`players/${state.uid}`);
    const existing = (await get(pRef)).val() || {};
    await set(pRef, {
      name: state.profile.name,
      avatar: state.profile.avatar,
      score: existing.score || 0,
      likes: existing.likes || 0,
      ntm: existing.ntm || 0,
      joinedAt: existing.joinedAt || Date.now(),
      spectatorFromRound: existing.spectatorFromRound ?? spectatorFromRound,
      lastSeen: Date.now(),
      disconnectedAt: null
    });
    onDisconnect(roomRef(`players/${state.uid}/disconnectedAt`)).set(Date.now());
    playSfx("join");
    subscribeRoom();
    startHeartbeat();
  } else {
    state.roomData.players[state.uid] = {
      name: state.profile.name, avatar: state.profile.avatar, score: 0, likes: 0, ntm: 0, joinedAt: Date.now(), spectatorFromRound: 0, lastSeen: Date.now()
    };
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
  clearInterval(state.heartbeatInterval);
}

function subscribeRoom() {
  clearRoomSubscriptions();

  const onErr = (branch) => (err) => {
    logDiag(`listener ${branch} error`, err?.code || err?.message);
    if (branch === "chat") $("chat-status").textContent = `Lecture tchat refusée (${err?.code || "RTDB"})`;
  };

  state.roomUnsubs.push(
    onValue(roomRef("meta"), (snap) => { state.roomData.meta = snap.val() || {}; syncRoomState(); }, onErr("meta")),
    onValue(roomRef("players"), (snap) => { state.roomData.players = snap.val() || {}; syncRoomState(); }, onErr("players")),
    onValue(roomRef(`kicked/${state.uid}`), (snap) => {
      if (snap.val()) {
        clearRoomSubscriptions();
        setDrawer(null);
        state.roomCode = null;
        $("room-badge").classList.add("hidden");
        $("home-status").textContent = "Tu as été expulsé du salon.";
        showScreen("home");
      }
    }, onErr("kicked")),
    onValue(roomRef("submissions"), (snap) => { state.roomData.submissions = snap.val() || {}; syncRoomState(); }, onErr("submissions")),
    onValue(roomRef("votes"), (snap) => { state.roomData.votes = snap.val() || {}; syncRoomState(); }, onErr("votes")),
    onValue(roomRef("chat"), (snap) => { state.roomData.chat = snap.val() || {}; renderChatFeed(); }, onErr("chat")),
    onValue(roomRef("reactions"), (snap) => { state.roomData.reactions = snap.val() || {}; renderChatFeed(); }, onErr("reactions")),
    onValue(ref(state.db, ".info/connected"), (snap) => {
      const ok = Boolean(snap.val());
      setConnBadge(ok ? "EN LIGNE" : "RECONNEXION...", !ok);
    })
  );
}

function isPlayerStale(p) {
  return Boolean(p?.disconnectedAt);
}

function isSpectator(p, roundNum) {
  return Boolean(p?.spectatorFromRound && roundNum > 0 && p.spectatorFromRound >= roundNum);
}

function getActivePlayerIds(data, roundNum = null) {
  const players = data.players || {};
  const r = roundNum ?? (data.meta?.round || 1);
  return Object.entries(players)
    .filter(([, p]) => {
      if (p?.disconnectedAt && Date.now() - p.disconnectedAt > RECONNECT_GRACE_MS) return false;
      if (isSpectator(p, r)) return false;
      return true;
    })
    .map(([id]) => id);
}

function comparePlayers(a, b) {
  const sa = a[1].score || 0, sb = b[1].score || 0;
  if (sb !== sa) return sb - sa;
  const la = a[1].likes || 0, lb = b[1].likes || 0;
  if (lb !== la) return lb - la;
  return (a[1].ntm || 0) - (b[1].ntm || 0);
}

function allPlayersSubmitted(data, roundNum) {
  const playerIds = getActivePlayerIds(data, roundNum);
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
  const eligibleIds = getActivePlayerIds(data, roundNum).filter((id) => id !== authorId);
  if (!eligibleIds.length) return true;
  const roundVotes = data.votes?.[roundNum] || {};
  return eligibleIds.every((pid) => hasVotedForTarget(roundVotes, pid, authorId));
}

function verdictMeta(val) {
  const num = Number(val);
  if (num === POINTS.like) return { label: "wula je like", cls: "verdict-tag--like" };
  if (num === POINTS.ntm) return { label: "nique ta mère", cls: "verdict-tag--ntm" };
  return { label: "mid", cls: "verdict-tag--mid" };
}

function renderLiveLeaderboard(data) {
  const list = $("live-leaderboard");
  if (!list) return;
  const meta = data.meta || {};
  const phase = meta.phase || "lobby";
  const roundNum = meta.round || 1;
  const entries = getRoundSubmissionEntries(data, roundNum);
  const currentAuthorId = (phase === "vote" || phase === "reveal") && entries[meta.voteIndex || 0]
    ? entries[meta.voteIndex || 0][0] : null;
  const roundVotes = data.votes?.[roundNum] || {};
  const players = data.players || {};

  const sig = JSON.stringify(
    Object.entries(players).sort(comparePlayers).map(([uid, p]) => [
      uid, p.name, p.avatar, p.score || 0, Boolean(p.disconnectedAt), isSpectator(p, roundNum),
      phase, roundNum, currentAuthorId,
      Boolean(data.submissions?.[roundNum]?.[uid]),
      currentAuthorId ? hasVotedForTarget(roundVotes, uid, currentAuthorId) : false
    ])
  );
  if (sig === state.lastPlayersSig) return;
  state.lastPlayersSig = sig;

  list.innerHTML = "";
  for (const [uid, p] of Object.entries(players).sort(comparePlayers)) {
    const li = document.createElement("li");
    li.className = "live-rank-item";
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const metaBox = document.createElement("div");
    metaBox.className = "live-player-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "live-player-name"; nameEl.textContent = p.name || "Joueur";
    metaBox.appendChild(nameEl);

    if (p.disconnectedAt) {
      const badge = document.createElement("span");
      badge.className = "vote-state-badge vote-state--stale";
      badge.textContent = "RECONNEXION...";
      metaBox.appendChild(badge);
    } else if (isSpectator(p, roundNum) && phase !== "lobby") {
      const badge = document.createElement("span");
      badge.className = "vote-state-badge vote-state--spec";
      badge.textContent = "SPECTATEUR";
      metaBox.appendChild(badge);
    } else if ((phase === "vote" || phase === "reveal") && currentAuthorId) {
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

function renderChatFeed() {
  const list = $("chat-messages");
  if (!list) return;
  const rawChat = state.roomData?.chat && typeof state.roomData.chat === "object" ? state.roomData.chat : {};
  const rawReactions = state.roomData?.reactions && typeof state.roomData.reactions === "object" ? state.roomData.reactions : {};

  const items = [
    ...Object.entries(rawChat).map(([id, m]) => ({ id, kind: "msg", ...(m || {}) })),
    ...Object.entries(rawReactions).map(([id, r]) => ({ id, kind: "reaction", text: r?.emoji || "", ...(r || {}) }))
  ]
    .filter((m) => typeof m.text === "string" && m.text.trim().length > 0)
    .sort((a, b) => (a.ts || 0) - (b.ts || 0) || a.id.localeCompare(b.id))
    .slice(-MAX_CHAT_MESSAGES);

  const shouldStickBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
  list.innerHTML = "";
  for (const m of items) {
    const li = document.createElement("li");
    li.className = `chat-msg ${m.kind === "reaction" ? "chat-msg--reaction" : ""}`;
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(m.avatar || DEFAULT_AVATAR); img.alt = "";
    const bodyWrap = document.createElement("div");
    const authorEl = document.createElement("span");
    authorEl.className = "chat-author"; authorEl.textContent = `${m.name || "Joueur"}: `;
    const textEl = document.createElement("span");
    textEl.className = "chat-body";
    textEl.textContent = m.kind === "reaction" ? `réagit ${m.text}` : m.text;
    bodyWrap.append(authorEl, textEl);
    li.append(img, bodyWrap);
    list.appendChild(li);
  }
  if (shouldStickBottom) list.scrollTop = list.scrollHeight;
}

function appendLocalChat(payload, kind = "msg") {
  if (kind === "reaction") {
    state.roomData.reactions = state.roomData.reactions || {};
    state.roomData.reactions[`local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`] = payload;
  } else {
    state.roomData.chat = state.roomData.chat || {};
    state.roomData.chat[`local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`] = payload;
  }
  renderChatFeed();
}

async function sendChatMessage(text) {
  const clean = (text || "").trim().slice(0, 160);
  if (!clean) return;
  const now = Date.now();
  if (now - state.lastChatAt < CHAT_COOLDOWN_MS) {
    $("chat-status").textContent = "Doucement, anti-spam actif.";
    return;
  }
  state.lastChatAt = now;
  $("chat-status").textContent = "";
  const payload = { uid: state.uid || "anon", name: state.profile.name || "Joueur", avatar: state.profile.avatar || DEFAULT_AVATAR, text: clean, ts: now };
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
  appendLocalChat(payload, "msg");
}

async function sendReaction(emoji) {
  const now = Date.now();
  if (now - state.lastReactionAt < REACTION_COOLDOWN_MS) return;
  state.lastReactionAt = now;
  const payload = { uid: state.uid || "anon", name: state.profile.name || "Joueur", avatar: state.profile.avatar || DEFAULT_AVATAR, emoji, ts: now };
  if (state.online && state.db && state.roomCode) {
    try {
      await push(roomRef("reactions"), payload);
      return;
    } catch {
      state.online = false;
    }
  }
  appendLocalChat(payload, "reaction");
}

async function kickPlayer(targetUid) {
  if (!state.isHost || !state.online || !state.roomCode || targetUid === state.uid) return;
  try {
    await set(roomRef(`kicked/${targetUid}`), true);
    await remove(roomRef(`players/${targetUid}`));
  } catch (err) {
    logDiag("kick failed", err?.code || err?.message);
  }
}

async function maybeElectNewHost(data) {
  if (!state.online || !state.roomCode) return;
  const meta = data.meta || {};
  const hostPlayer = data.players?.[meta.hostId];
  if (!hostPlayer?.disconnectedAt || Date.now() - hostPlayer.disconnectedAt <= RECONNECT_GRACE_MS) return;
  const candidates = Object.entries(data.players || {})
    .filter(([, p]) => !p.disconnectedAt)
    .sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  if (candidates[0]?.[0] === state.uid) {
    await update(roomRef("meta"), { hostId: state.uid, updatedAt: Date.now() }).catch(() => {});
  }
}

function syncRoomState() {
  const data = state.roomData;
  const meta = data.meta || {};
  state.isHost = meta.hostId === state.uid;
  const players = data.players || {};
  const roundNum = meta.round || 1;
  const voteIndex = Number(meta.voteIndex) || 0;
  const phase = meta.phase || "lobby";

  const list = $("player-list");
  list.innerHTML = "";
  for (const [uid, p] of Object.entries(players)) {
    const li = document.createElement("li");
    li.className = `player-chip ${isPlayerStale(p) ? "player-chip--stale" : ""}`;
    const main = document.createElement("div");
    main.className = "player-chip-main";
    const img = document.createElement("img");
    img.className = "avatar-img"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const span = document.createElement("span");
    span.textContent = p.disconnectedAt ? `${p.name || "Joueur"} (reco...)` : (p.name || "Joueur");
    main.append(img, span);
    li.appendChild(main);

    if (state.isHost && uid !== state.uid && state.online) {
      const kickBtn = document.createElement("button");
      kickBtn.type = "button";
      kickBtn.className = "btn btn-kick";
      kickBtn.textContent = "Virer";
      kickBtn.addEventListener("click", () => kickPlayer(uid));
      li.appendChild(kickBtn);
    }
    list.appendChild(li);
  }

  $("btn-start-game").classList.toggle("hidden", !state.isHost);
  $("btn-close-room").classList.toggle("hidden", !state.isHost);
  $("btn-archive-room").classList.toggle("hidden", !state.isHost);

  renderLiveLeaderboard(data);
  if (!state.isHost) maybeElectNewHost(data);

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
        const key = `to-reveal-${roundNum}-${voteIndex}`;
        if (state.transitioningKey !== key) {
          state.transitioningKey = key;
          clearInterval(state.voteTimerInterval);
          moveToReveal(roundNum, voteIndex, entries.length).catch(() => { state.transitioningKey = ""; });
        }
        return;
      }
    }
  }

  const stageSig = `${phase}|${roundNum}|${voteIndex}|${meta.endsAt || 0}|${meta.voteEndsAt || 0}|${meta.revealEndsAt || 0}`;
  const stageChanged = stageSig !== state.lastStageSig;
  state.lastStageSig = stageSig;

  if (phase === "lobby" || phase === "archived") {
    state.transitioningKey = "";
    state.gameStartFxPlayed = false;
    setDrawer(null);
    clearInterval(state.timerInterval);
    clearInterval(state.voteTimerInterval);
    clearInterval(state.revealTimerInterval);
    setMusicPhase("lobby");
    if (phase === "archived") {
      $("home-status").textContent = "Salon archivé et purgé.";
      showScreen("home");
    } else showScreen("lobby");
  } else if (phase === "round") {
    clearInterval(state.voteTimerInterval);
    clearInterval(state.revealTimerInterval);
    setMusicPhase("round");
    $("view-round").classList.remove("hidden");
    $("view-vote").classList.add("hidden");
    $("view-reveal").classList.add("hidden");
    showScreen("ingame");
    if (!state.gameStartFxPlayed) {
      state.gameStartFxPlayed = true;
      triggerStageFx("start", `MANCHE ${roundNum} — C'EST PARTI`, 1900);
    }
    if (stageChanged || state.lastRoundSeen !== roundNum) {
      setupRound(roundNum, meta.endsAt || Date.now() + ROUND_SECONDS * 1000);
    }
  } else if (phase === "vote") {
    clearInterval(state.timerInterval);
    clearInterval(state.revealTimerInterval);
    setMusicPhase("vote");
    $("view-round").classList.add("hidden");
    $("view-vote").classList.remove("hidden");
    $("view-reveal").classList.add("hidden");
    showScreen("ingame");
    const voteKey = `${roundNum}-${voteIndex}`;
    if (stageChanged && state.lastVoteKeySeen && state.lastVoteKeySeen !== voteKey && voteIndex > 0) {
      triggerStageFx("goofy", "BOING ! SUIVANT", 2100);
    }
    state.lastVoteKeySeen = voteKey;
    if (stageChanged) setupVote(roundNum, voteIndex, meta.voteEndsAt || Date.now() + VOTE_SECONDS * 1000);
  } else if (phase === "reveal") {
    clearInterval(state.timerInterval);
    clearInterval(state.voteTimerInterval);
    $("view-round").classList.add("hidden");
    $("view-vote").classList.add("hidden");
    $("view-reveal").classList.remove("hidden");
    showScreen("ingame");
    if (stageChanged) setupReveal(roundNum, voteIndex, meta.revealEndsAt || Date.now() + REVEAL_SECONDS * 1000);
  } else if (phase === "podium") {
    state.transitioningKey = "";
    setDrawer(null);
    clearInterval(state.timerInterval);
    clearInterval(state.voteTimerInterval);
    clearInterval(state.revealTimerInterval);
    setMusicPhase("podium");
    if (stageChanged) {
      playSfx("podium");
      renderPodium();
    }
    showScreen("podium");
  }
}

async function startRound(roundNum) {
  state.transitioningKey = "";
  state.lastVoteKeySeen = "";
  const endsAt = Date.now() + ROUND_SECONDS * 1000;
  const payload = { phase: "round", round: roundNum, endsAt, voteIndex: 0, voteEndsAt: 0, revealEndsAt: 0, updatedAt: Date.now() };
  if (state.online) await update(roomRef("meta"), payload);
  else { state.roomData.meta = { ...state.roomData.meta, ...payload }; syncRoomState(); }
}

function setupRound(roundNum, endsAt) {
  if (state.lastRoundSeen !== roundNum) {
    state.lastRoundSeen = roundNum;
    state.submittedRound = 0;
    state.rerollsLeft = MAX_REROLLS;
    state.roundPhoto = pickRandomPhoto();
    state.countdownPlayed = false;
    $("meme-text").value = "";
    $("meme-char-count").textContent = "0 / 220";
    $("btn-reroll").disabled = false;
    $("btn-submit-meme").disabled = false;
    $("round-status").textContent = "";
  }
  const spec = isSpectator(state.roomData?.players?.[state.uid], roundNum);
  $("btn-submit-meme").disabled = spec || state.submittedRound === roundNum;
  $("btn-reroll").disabled = spec || state.rerollsLeft === 0;
  if (spec) $("round-status").textContent = "Mode spectateur : tu rejoindras la manche suivante.";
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
  state.timerInterval = window.setInterval(updateClock, 500);
}

async function rerollPhoto() {
  if (state.rerollsLeft <= 0) return;
  state.rerollsLeft -= 1;
  state.roundPhoto = pickRandomPhoto(state.roundPhoto);
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  if (state.rerollsLeft === 0) $("btn-reroll").disabled = true;
  playSfx("reroll");
  await renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");
}

async function submitMeme() {
  const round = state.roomData?.meta?.round || 1;
  if (state.submittedRound === round || isSpectator(state.roomData?.players?.[state.uid], round)) return;
  const payload = { photo: state.roundPhoto, text: ($("meme-text").value || "").trim().slice(0, 220), submittedAt: Date.now() };
  if (state.online) await set(roomRef(`submissions/${round}/${state.uid}`), payload);
  else { state.roomData.submissions[round] = state.roomData.submissions[round] || {}; state.roomData.submissions[round][state.uid] = payload; }
  state.submittedRound = round;
  playSfx("submit");
  $("btn-submit-meme").disabled = true;
  $("round-status").textContent = "Mème validé.";
  if (!state.online) syncRoomState();
}

async function moveToVote(roundNum) {
  const voteEndsAt = Date.now() + VOTE_SECONDS * 1000;
  const payload = { phase: "vote", round: roundNum, voteIndex: 0, voteEndsAt, revealEndsAt: 0, updatedAt: Date.now() };
  if (state.online) { await update(roomRef("meta"), payload); state.transitioningKey = ""; }
  else { state.roomData.meta = { ...state.roomData.meta, ...payload }; state.transitioningKey = ""; syncRoomState(); }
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
      const key = `to-reveal-${roundNum}-${safeIndex}`;
      if (state.isHost && state.transitioningKey !== key) { state.transitioningKey = key; await moveToReveal(roundNum, safeIndex, entries.length); }
    }
  };
  updateVoteClock();
  state.voteTimerInterval = window.setInterval(updateVoteClock, 500);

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

  const spec = isSpectator(state.roomData?.players?.[state.uid], roundNum);
  const isSelf = authorId === state.uid;
  const alreadyVoted = hasVotedForTarget(state.roomData?.votes?.[roundNum], state.uid, authorId);
  $("btn-vote-like").disabled = spec || isSelf || alreadyVoted;
  $("btn-vote-mid").disabled = spec || isSelf || alreadyVoted;
  $("btn-vote-ntm").disabled = spec || isSelf || alreadyVoted;
  $("vote-status").textContent = spec ? "Mode spectateur." : isSelf ? "Tu ne peux pas voter pour ton propre mème." : alreadyVoted ? "Vote enregistré, en attente des autres..." : "";
}

async function castVote(value, sfxKey, animKind) {
  const meta = state.roomData?.meta || {};
  if (meta.phase !== "vote") return;
  const round = meta.round || 1;
  const voteIndex = Number(meta.voteIndex) || 0;
  const entries = getRoundSubmissionEntries(state.roomData, round);
  if (!entries[voteIndex]) return;
  const [targetId] = entries[voteIndex];
  if (!targetId || targetId === state.uid) return;

  if (state.online) {
    try { await set(roomRef(`votes/${round}/${state.uid}/${targetId}`), value); }
    catch (err) { $("vote-status").textContent = `Vote refusé (${err?.code || "RTDB"})`; return; }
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

async function moveToReveal(roundNum, voteIndex) {
  await recomputeScores();
  const revealEndsAt = Date.now() + REVEAL_SECONDS * 1000;
  const payload = { phase: "reveal", round: roundNum, voteIndex, revealEndsAt, updatedAt: Date.now() };
  if (state.online) { await update(roomRef("meta"), payload); state.transitioningKey = ""; }
  else { state.roomData.meta = { ...state.roomData.meta, ...payload }; state.transitioningKey = ""; syncRoomState(); }
}

function setupReveal(roundNum, voteIndex, revealEndsAt) {
  const entries = getRoundSubmissionEntries(state.roomData, roundNum);
  const total = entries.length;
  const safeIndex = Math.min(Math.max(0, voteIndex), Math.max(0, total - 1));
  $("reveal-label").textContent = `RÉVÉLATION — MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("reveal-progress").textContent = `${total ? safeIndex + 1 : 0} / ${total}`;

  const list = $("reveal-votes-list");
  list.innerHTML = "";

  if (entries[safeIndex]) {
    const [authorId, meme] = entries[safeIndex];
    const author = state.roomData?.players?.[authorId] || { name: "Joueur", avatar: DEFAULT_AVATAR };
    const authorBox = $("reveal-author");
    authorBox.innerHTML = "";
    const aImg = document.createElement("img");
    aImg.className = "avatar-img"; aImg.src = encodeAssetUrl(author.avatar || DEFAULT_AVATAR); aImg.alt = "";
    const aSpan = document.createElement("span"); aSpan.textContent = author.name || "Joueur";
    authorBox.append(aImg, aSpan);
    renderMemeToCanvas($("reveal-canvas"), meme.text, meme.photo, "reveal");

    const roundVotes = state.roomData?.votes?.[roundNum] || {};
    const players = state.roomData?.players || {};
    const rows = Object.entries(players).filter(([pid, p]) => pid !== authorId && !isSpectator(p, roundNum));

    for (const [voterId, voter] of rows) {
      const rawVal = roundVotes?.[voterId]?.[authorId];
      const li = document.createElement("li");
      li.className = "reveal-vote-item";

      const vWrap = document.createElement("div");
      vWrap.className = "reveal-voter";
      const vImg = document.createElement("img");
      vImg.className = "avatar-img"; vImg.src = encodeAssetUrl(voter.avatar || DEFAULT_AVATAR); vImg.alt = "";
      const vName = document.createElement("span"); vName.textContent = voter.name || "Joueur";
      vWrap.append(vImg, vName);

      const tag = document.createElement("span");
      if (rawVal === undefined || rawVal === null) {
        tag.className = "verdict-tag verdict-tag--mid";
        tag.textContent = "absent";
      } else {
        const vm = verdictMeta(rawVal);
        tag.className = `verdict-tag ${vm.cls}`;
        tag.textContent = vm.label;
      }
      li.append(vWrap, tag);
      list.appendChild(li);
    }
  }

  clearInterval(state.revealTimerInterval);
  const clock = $("reveal-timer");
  const updateRevealClock = async () => {
    const rem = Math.max(0, Math.ceil((revealEndsAt - Date.now()) / 1000));
    clock.textContent = `${rem}s`;
    if (rem === 0) {
      clearInterval(state.revealTimerInterval);
      const key = `after-reveal-${roundNum}-${safeIndex}`;
      if (state.isHost && state.transitioningKey !== key) {
        state.transitioningKey = key;
        if (safeIndex + 1 < total) {
          const nextEndsAt = Date.now() + VOTE_SECONDS * 1000;
          const payload = { phase: "vote", voteIndex: safeIndex + 1, voteEndsAt: nextEndsAt, revealEndsAt: 0, updatedAt: Date.now() };
          if (state.online) { await update(roomRef("meta"), payload); state.transitioningKey = ""; }
          else { state.roomData.meta = { ...state.roomData.meta, ...payload }; state.transitioningKey = ""; syncRoomState(); }
        } else {
          await advanceFromVote();
        }
      }
    }
  };
  updateRevealClock();
  state.revealTimerInterval = window.setInterval(updateRevealClock, 500);
}

async function advanceFromVote() {
  clearInterval(state.voteTimerInterval);
  clearInterval(state.revealTimerInterval);
  const round = state.roomData?.meta?.round || 1;
  await recomputeScores();
  if (round < TOTAL_ROUNDS) await startRound(round + 1);
  else if (state.online) { await update(roomRef("meta"), { phase: "podium", updatedAt: Date.now() }); state.transitioningKey = ""; }
  else { state.roomData.meta.phase = "podium"; state.transitioningKey = ""; syncRoomState(); }
}

async function recomputeScores() {
  const players = state.roomData?.players || {};
  const totals = {};
  const history = {};
  for (const id of Object.keys(players)) {
    totals[id] = { score: 0, likes: 0, ntm: 0, mid: 0 };
    history[id] = [];
  }
  for (const [roundKey, roundVotes] of Object.entries(state.roomData?.votes || {})) {
    for (const targets of Object.values(roundVotes || {})) {
      for (const [targetId, rawVal] of Object.entries(targets || {})) {
        if (!totals[targetId] || rawVal === undefined || rawVal === null) continue;
        const val = Number(rawVal);
        if (Number.isNaN(val)) continue;
        totals[targetId].score += val;
        if (val === POINTS.like) totals[targetId].likes += 1;
        else if (val === POINTS.ntm) totals[targetId].ntm += 1;
        else totals[targetId].mid += 1;
        history[targetId].push({ round: Number(roundKey), val });
      }
    }
  }
  state.voteHistory = history;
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

function pickTrashTitle(uid, p, idx, total) {
  const hist = state.voteHistory?.[uid] || [];
  const ntmCount = hist.filter((h) => h.val === POINTS.ntm).length;
  const likeCount = hist.filter((h) => h.val === POINTS.like).length;
  if (idx === total - 1 && total > 1) return "Déchet certifié";
  if (ntmCount >= likeCount + 2) return "Menace publique";
  return TRASH_TITLES[idx % TRASH_TITLES.length];
}

async function shareCompositePng(dataUrl, filename) {
  if (navigator.share && navigator.canShare) {
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      const file = new File([blob], filename, { type: "image/png" });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: "Sacré Meme", files: [file] });
        return;
      }
    } catch {}
  }
  await navigator.clipboard?.writeText(getInviteUrl(state.roomCode || ""));
}

async function renderPodium() {
  const players = Object.entries(state.roomData?.players || {}).sort(comparePlayers);
  const top3 = $("podium-top3");
  top3.innerHTML = "";
  players.slice(0, 3).forEach(([uid, p], idx) => {
    const div = document.createElement("div");
    div.className = `podium-tile ${idx === 0 ? "rank-1" : ""}`;
    const badge = document.createElement("div"); badge.className = "hud-pill"; badge.textContent = `#${idx + 1}`;
    const img = document.createElement("img"); img.className = "avatar-img"; img.style.cssText = "width:74px;height:74px;margin:12px auto;"; img.src = encodeAssetUrl(p.avatar || DEFAULT_AVATAR); img.alt = "";
    const name = document.createElement("div"); const strong = document.createElement("strong"); strong.textContent = p.name || "Joueur"; name.appendChild(strong);
    const trash = document.createElement("div"); trash.className = "trash-title"; trash.textContent = pickTrashTitle(uid, p, idx, players.length);
    const score = document.createElement("div"); score.textContent = `${p.score || 0} pts (${p.likes || 0} likes / ${p.ntm || 0} ntm)`;
    div.append(badge, img, name, trash, score);
    top3.appendChild(div);
  });

  const lb = $("leaderboard");
  lb.innerHTML = "";
  players.forEach(([uid, p], idx) => {
    const li = document.createElement("li");
    li.textContent = `${p.name || "Joueur"} — ${p.score || 0} pts (${pickTrashTitle(uid, p, idx, players.length)})`;
    lb.appendChild(li);
  });

  const gallery = $("gallery-exports");
  gallery.innerHTML = "";
  for (const [roundKey, roundSubs] of Object.entries(state.roomData?.submissions || {})) {
    for (const [authorId, meme] of Object.entries(roundSubs || {})) {
      const author = state.roomData?.players?.[authorId] || { name: "Joueur" };
      const dataUrl = await buildCompositeExportDataUrl(meme, author.name, roundKey);
      const slug = (author.name || "joueur").toLowerCase().replace(/[^a-z0-9]+/g, "-") || "joueur";
      const filename = `sacre-meme-m${String(roundKey).padStart(2, "0")}-${slug}.png`;

      const item = document.createElement("div"); item.className = "export-card";
      const img = document.createElement("img"); img.src = dataUrl; img.alt = filename;
      const actions = document.createElement("div"); actions.className = "export-actions";
      const link = document.createElement("a"); link.className = "btn btn-outline"; link.href = dataUrl; link.download = filename; link.textContent = "DL";
      const shareBtn = document.createElement("button"); shareBtn.type = "button"; shareBtn.className = "btn btn-accent"; shareBtn.textContent = "PARTAGER";
      shareBtn.addEventListener("click", () => shareCompositePng(dataUrl, filename));
      actions.append(link, shareBtn);
      item.append(img, actions); gallery.appendChild(item);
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
    preloadRemoteAudio();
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

  $("photo-file-input").addEventListener("change", async (e) => {
    await addPhotosToProject(e.target.files);
    e.target.value = "";
  });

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
    setDrawer(null); clearInterval(state.timerInterval); clearInterval(state.voteTimerInterval); clearInterval(state.revealTimerInterval);
    if (state.online && state.roomCode) await remove(roomRef()).catch(() => {});
    state.roomCode = null; $("room-badge").classList.add("hidden"); showScreen("home");
  });

  $("meme-text").addEventListener("input", () => {
    const v = $("meme-text").value;
    $("meme-char-count").textContent = `${v.length} / 220`;
    renderMemeToCanvas($("meme-canvas"), v, state.roundPhoto, "round");
  });
  $("btn-reroll").addEventListener("click", rerollPhoto);
  $("btn-submit-meme").addEventListener("click", submitMeme);

  $("btn-vote-like").addEventListener("click", () => castVote(POINTS.like, "voteLike", "like"));
  $("btn-vote-mid").addEventListener("click", () => castVote(POINTS.mid, "voteMid", "mid"));
  $("btn-vote-ntm").addEventListener("click", () => castVote(POINTS.ntm, "voteNtm", "ntm"));

  for (const btn of document.querySelectorAll(".reaction-btn")) {
    btn.addEventListener("click", () => sendReaction(btn.dataset.reaction || "💀"));
  }

  const handleChatSubmit = async (e) => {
    if (e) e.preventDefault();
    if (state.sendingChat) return;
    const input = $("chat-input");
    const val = input.value.trim();
    if (!val) return;
    state.sendingChat = true;
    input.value = "";
    try { await sendChatMessage(val); }
    finally { state.sendingChat = false; }
  };
  $("chat-form").addEventListener("submit", handleChatSubmit);

  $("fab-leaderboard").addEventListener("click", () => setDrawer(state.activeDrawer === "leaderboard" ? null : "leaderboard"));
  $("fab-chat").addEventListener("click", () => setDrawer(state.activeDrawer === "chat" ? null : "chat"));
  $("drawer-backdrop").addEventListener("click", () => setDrawer(null));
  for (const btn of document.querySelectorAll("[data-close-drawer]")) btn.addEventListener("click", () => setDrawer(null));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.activeDrawer) setDrawer(null); });

  $("btn-replay").addEventListener("click", async () => {
    state.lastRoundSeen = 0; state.submittedRound = 0; state.transitioningKey = ""; state.lastVoteKeySeen = ""; state.lastStageSig = "";
    if (state.online && state.isHost) await update(roomRef("meta"), { phase: "lobby", round: 0, endsAt: 0, voteIndex: 0, voteEndsAt: 0, revealEndsAt: 0, updatedAt: Date.now() });
    else showScreen("lobby");
  });

  $("btn-archive-room").addEventListener("click", async () => {
    if (!state.isHost || !state.online || !state.roomCode) return;
    await update(roomRef(), {
      "meta/phase": "archived",
      "meta/updatedAt": Date.now(),
      submissions: null,
      votes: null,
      chat: null,
      reactions: null
    }).catch(() => {});
    clearRoomSubscriptions();
    state.roomCode = null;
    $("room-badge").classList.add("hidden");
    $("home-status").textContent = "Salon archivé et purgé.";
    showScreen("home");
  });

  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || !state.online || !state.roomCode || !state.uid) return;
    try { await update(roomRef(`players/${state.uid}`), { lastSeen: Date.now(), disconnectedAt: null }); } catch {}
  });
}

bindEvents();