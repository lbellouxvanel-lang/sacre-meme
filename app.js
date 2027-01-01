import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  get,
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

const TOTAL_ROUNDS = 10;
const ROUND_SECONDS = 90;
const MAX_REROLLS = 10;
const FADE_MS = 900;

const state = {
  manifest: null,
  uid: null,
  roomCode: null,
  isHost: false,
  online: false,
  db: null,
  roomUnsub: null,
  roomData: null,
  profile: { name: "", avatar: "assets/avatars/01.webp" },
  roundPhoto: null,
  rerollsLeft: MAX_REROLLS,
  lastRoundSeen: 0,
  voteIndex: 0,
  timerInterval: null,
  countdownPlayed: false,
  audio: {
    muted: false,
    musicVol: 0.45,
    sfxVol: 0.8,
    currentPhase: null,
    missingTracks: [],
    fadeTimer: null,
    slotA: new Audio(),
    slotB: new Audio(),
    activeSlot: "A"
  }
};

const $ = (id) => document.getElementById(id);

function encodeAssetUrl(path) {
  return encodeURI(path || "");
}

function showScreen(name) {
  for (const el of document.querySelectorAll(".screen")) {
    el.classList.add("hidden");
    el.classList.remove("screen--in");
  }
  const target = $(`screen-${name}`);
  if (target) {
    target.classList.remove("hidden");
    void target.offsetWidth;
    target.classList.add("screen--in");
  }
}

function setTitleImageWithFallback(candidates) {
  const img = $("title-image");
  const fallback = $("title-fallback");
  const msg = $("title-missing-msg");
  const list = candidates.filter(Boolean);
  let idx = 0;

  function tryNext() {
    if (idx >= list.length) {
      img.classList.add("hidden");
      fallback.classList.remove("hidden");
      msg.textContent = `Aucun visuel trouvé (${list.join(" / ")}).`;
      return;
    }
    const candidate = list[idx++];
    img.onload = () => {
      fallback.classList.add("hidden");
      img.classList.remove("hidden");
    };
    img.onerror = tryNext;
    img.src = encodeAssetUrl(candidate);
  }
  tryNext();
}

async function loadManifest() {
  const res = await fetch("assets/manifest.json", { cache: "no-store" });
  if (!res.ok) throw new Error("Manifest introuvable");
  state.manifest = await res.json();
  const titleCandidates = [
    state.manifest.titleImage,
    "assets/title.png",
    "assets/title.webp"
  ];
  setTitleImageWithFallback(titleCandidates);
}

function recordMissingTrack(label) {
  if (!state.audio.missingTracks.includes(label)) {
    state.audio.missingTracks.push(label);
  }
  const pill = $("audio-diag");
  if (pill) {
    pill.textContent = `Audio manquant : ${state.audio.missingTracks.join(", ")}`;
    pill.classList.remove("hidden");
  }
}

function playSfx(key) {
  if (state.audio.muted) return;
  const src = state.manifest?.audio?.sfx?.[key];
  if (!src) return;
  const el = new Audio(encodeAssetUrl(src));
  el.volume = state.audio.sfxVol;
  el.onerror = () => recordMissingTrack(`sfx/${key}`);
  el.play().catch(() => {});
}

function getSlot(name) {
  return name === "A" ? state.audio.slotA : state.audio.slotB;
}

function fadeAudio(el, fromVol, toVol, durationMs, onDone) {
  const start = performance.now();
  function step(now) {
    const t = Math.min(1, (now - start) / durationMs);
    el.volume = Math.max(0, Math.min(1, fromVol + (toVol - fromVol) * t));
    if (t < 1) {
      state.audio.fadeTimer = requestAnimationFrame(step);
    } else if (onDone) {
      onDone();
    }
  }
  cancelAnimationFrame(state.audio.fadeTimer);
  state.audio.fadeTimer = requestAnimationFrame(step);
}

function stopAllMusicImmediate() {
  cancelAnimationFrame(state.audio.fadeTimer);
  for (const el of [state.audio.slotA, state.audio.slotB]) {
    el.pause();
    el.volume = 0;
  }
}

function setMusicPhase(phase) {
  if (state.audio.currentPhase === phase) return;
  state.audio.currentPhase = phase;
  if (state.audio.muted) return;

  const entry = state.manifest?.audio?.music?.[phase];
  if (!entry) return;

  const prevSlot = getSlot(state.audio.activeSlot);
  const nextName = state.audio.activeSlot === "A" ? "B" : "A";
  const nextSlot = getSlot(nextName);
  state.audio.activeSlot = nextName;

  const isStream = typeof entry === "object" && entry.type === "stream";
  const primarySrc = isStream ? entry.src : encodeAssetUrl(typeof entry === "string" ? entry : entry.src);
  const fallbackSrc = isStream && entry.fallback ? encodeAssetUrl(entry.fallback) : null;

  nextSlot.loop = !isStream;
  nextSlot.volume = 0;
  nextSlot.onerror = () => {
    if (fallbackSrc && nextSlot.src !== fallbackSrc) {
      nextSlot.src = fallbackSrc;
      nextSlot.play().catch(() => recordMissingTrack(phase));
    } else {
      recordMissingTrack(phase);
    }
  };
  nextSlot.src = primarySrc;

  nextSlot.play().then(() => {
    fadeAudio(nextSlot, 0, state.audio.musicVol, FADE_MS);
  }).catch(() => {
    if (fallbackSrc) {
      nextSlot.src = fallbackSrc;
      nextSlot.play().then(() => fadeAudio(nextSlot, 0, state.audio.musicVol, FADE_MS)).catch(() => recordMissingTrack(phase));
    } else {
      recordMissingTrack(phase);
    }
  });

  if (!prevSlot.paused) {
    const startVol = prevSlot.volume;
    fadeAudio(prevSlot, startVol, 0, FADE_MS, () => {
      prevSlot.pause();
      if (prevSlot.src.includes("zeno.fm")) prevSlot.src = "";
    });
  }
}

function applyMusicVolume() {
  if (state.audio.muted) return;
  getSlot(state.audio.activeSlot).volume = state.audio.musicVol;
}

async function initFirebase() {
  try {
    const app = initializeApp(FIREBASE_CONFIG);
    const auth = getAuth(app);
    const cred = await signInAnonymously(auth);
    state.uid = cred.user.uid;
    state.db = getDatabase(app);
    state.online = true;
  } catch {
    state.uid = `local-${crypto.randomUUID().slice(0, 8)}`;
    state.online = false;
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
  while (candidate === excludePath && guard < 10) {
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

  function wrapLines(size) {
    ctx.font = `900 ${size}px Impact, "Arial Black", sans-serif`;
    const paragraphs = clean.split("\n");
    const lines = [];
    for (const para of paragraphs) {
      if (!para.trim()) {
        lines.push("");
        continue;
      }
      const words = para.trim().split(/\s+/);
      let current = "";
      for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) {
          current = test;
        } else {
          if (current) lines.push(current);
          if (ctx.measureText(word).width <= maxWidth) {
            current = word;
          } else {
            let chunk = "";
            for (const ch of word) {
              const nextChunk = chunk + ch;
              if (ctx.measureText(nextChunk).width <= maxWidth) {
                chunk = nextChunk;
              } else {
                if (chunk) lines.push(chunk);
                chunk = ch;
              }
            }
            current = chunk;
          }
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  let bestSize = minSize;
  let bestLines = wrapLines(minSize);
  let bestLineHeight = minSize * 1.08;
  let lo = minSize;
  let hi = maxSize;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const lines = wrapLines(mid);
    const lineHeight = mid * 1.08;
    const totalHeight = lines.length * lineHeight;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 0);

    if (totalHeight <= maxHeight && widest <= maxWidth) {
      bestSize = mid;
      bestLines = lines;
      bestLineHeight = lineHeight;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  ctx.font = `900 ${bestSize}px Impact, "Arial Black", sans-serif`;
  ctx.fillStyle = "#0f1115";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const totalHeight = bestLines.length * bestLineHeight;
  let y = box.y + (box.height - totalHeight) / 2 + bestLineHeight / 2;
  for (const line of bestLines) {
    ctx.fillText(line, box.x + box.width / 2, y);
    y += bestLineHeight;
  }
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

async function renderMemeToCanvas(canvas, text, photoPath) {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const topHeight = Math.round(size * 0.2);
  const photoHeight = size - topHeight;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);

  if (photoPath) {
    const img = await loadImage(photoPath);
    if (img) {
      ctx.drawImage(img, 0, topHeight, size, photoHeight);
    } else {
      ctx.fillStyle = "#e6e1d6";
      ctx.fillRect(0, topHeight, size, photoHeight);
    }
  }

  ctx.fillStyle = "#0f1115";
  ctx.fillRect(0, topHeight - 3, size, 3);

  drawFittedMemeText(ctx, text, {
    x: 0,
    y: 0,
    width: size,
    height: topHeight,
    padX: 16,
    padY: 12
  });
}

function renderAvatarGrid() {
  const avatars = state.manifest?.avatars || [];
  const grid = $("avatar-grid");
  grid.innerHTML = "";
  for (const src of avatars) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `avatar-option ${state.profile.avatar === src ? "selected" : ""}`;
    btn.innerHTML = `<img class="avatar-img" src="${encodeAssetUrl(src)}" alt="Avatar" />`;
    btn.addEventListener("click", () => {
      state.profile.avatar = src;
      renderAvatarGrid();
    });
    grid.appendChild(btn);
  }
}

function roomRef(path = "") {
  return ref(state.db, `rooms/${state.roomCode}${path ? `/${path}` : ""}`);
}

async function createRoom() {
  const code = randomCode();
  state.roomCode = code;
  state.isHost = true;
  if (state.online) {
    await set(roomRef("meta"), { hostId: state.uid, phase: "lobby", round: 0, endsAt: 0 });
  } else {
    state.roomData = {
      meta: { hostId: state.uid, phase: "lobby", round: 0, endsAt: 0 },
      players: {},
      submissions: {},
      votes: {}
    };
  }
  showScreen("profile");
}

async function joinRoom(code) {
  const clean = (code || "").trim().toUpperCase();
  if (clean.length !== 4) {
    $("home-status").textContent = "Code à 4 caractères requis.";
    return;
  }
  if (state.online) {
    const snap = await get(ref(state.db, `rooms/${clean}/meta`));
    if (!snap.exists()) {
      $("home-status").textContent = "Salon introuvable.";
      return;
    }
    state.isHost = snap.val().hostId === state.uid;
  } else {
    state.isHost = true;
  }
  state.roomCode = clean;
  showScreen("profile");
}

async function enterLobby() {
  const name = ($("player-name").value || "").trim() || "Joueur";
  state.profile.name = name;
  $("room-badge").textContent = state.roomCode;
  $("room-badge").classList.remove("hidden");
  $("lobby-code").textContent = state.roomCode;
  $("lobby-mode").textContent = state.online ? "Firebase RTDB" : "Mode démo local";

  if (state.online) {
    const pRef = roomRef(`players/${state.uid}`);
    await set(pRef, { name: state.profile.name, avatar: state.profile.avatar, score: 0, likes: 0, ntm: 0 });
    onDisconnect(pRef).remove();
    playSfx("join");
    subscribeRoom();
  } else {
    state.roomData.players[state.uid] = {
      name: state.profile.name,
      avatar: state.profile.avatar,
      score: 0,
      likes: 0,
      ntm: 0
    };
    syncRoomState(state.roomData);
  }
  showScreen("lobby");
}

function subscribeRoom() {
  if (state.roomUnsub) state.roomUnsub();
  state.roomUnsub = onValue(roomRef(), (snap) => {
    const data = snap.val();
    if (!data) return;
    state.roomData = data;
    syncRoomState(data);
  });
}

function syncRoomState(data) {
  const meta = data.meta || {};
  state.isHost = meta.hostId === state.uid;
  const players = data.players || {};

  const list = $("player-list");
  list.innerHTML = "";
  for (const [, p] of Object.entries(players)) {
    const li = document.createElement("li");
    li.className = "player-chip";
    li.innerHTML = `<img class="avatar-img" src="${encodeAssetUrl(p.avatar)}" alt="" /><span>${p.name}</span>`;
    list.appendChild(li);
  }

  $("btn-start-game").classList.toggle("hidden", !state.isHost);
  $("btn-close-room").classList.toggle("hidden", !state.isHost);

  const phase = meta.phase || "lobby";
  if (phase === "lobby") {
    setMusicPhase("lobby");
    showScreen("lobby");
  } else if (phase === "round") {
    setMusicPhase("round");
    setupRound(meta.round || 1, meta.endsAt || Date.now() + ROUND_SECONDS * 1000);
    showScreen("round");
  } else if (phase === "vote") {
    setMusicPhase("vote");
    setupVote(meta.round || 1);
    showScreen("vote");
  } else if (phase === "podium") {
    setMusicPhase("podium");
    playSfx("podium");
    renderPodium();
    showScreen("podium");
  }
}

async function startRound(roundNum) {
  const endsAt = Date.now() + ROUND_SECONDS * 1000;
  if (state.online) {
    await update(roomRef("meta"), { phase: "round", round: roundNum, endsAt });
  } else {
    state.roomData.meta = { ...state.roomData.meta, phase: "round", round: roundNum, endsAt };
    syncRoomState(state.roomData);
  }
}

function setupRound(roundNum, endsAt) {
  if (state.lastRoundSeen !== roundNum) {
    state.lastRoundSeen = roundNum;
    state.rerollsLeft = MAX_REROLLS;
    state.roundPhoto = pickRandomPhoto();
    state.countdownPlayed = false;
    $("meme-text").value = "";
    $("btn-reroll").disabled = false;
    $("btn-submit-meme").disabled = false;
    $("round-status").textContent = "";
  }
  $("round-label").textContent = `MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto);

  clearInterval(state.timerInterval);
  const clock = $("round-timer");
  state.timerInterval = setInterval(async () => {
    const rem = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    clock.textContent = `${rem}s`;
    clock.classList.toggle("hud-clock--urgent", rem <= 10 && rem > 0);
    if (rem <= 10 && rem > 0 && !state.countdownPlayed) {
      state.countdownPlayed = true;
      playSfx("countdown");
    }
    if (rem === 0) {
      clearInterval(state.timerInterval);
      clock.classList.remove("hud-clock--urgent");
      if (state.isHost) await moveToVote(roundNum);
    }
  }, 250);
}

async function rerollPhoto() {
  if (state.rerollsLeft <= 0) return;
  state.rerollsLeft -= 1;
  state.roundPhoto = pickRandomPhoto(state.roundPhoto);
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  if (state.rerollsLeft === 0) $("btn-reroll").disabled = true;
  playSfx("reroll");

  const box = $("round-canvas-box");
  box.classList.remove("meme-box--reroll");
  void box.offsetWidth;
  box.classList.add("meme-box--reroll");

  await renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto);
}

async function submitMeme() {
  const round = state.roomData?.meta?.round || 1;
  const payload = { photo: state.roundPhoto, text: ($("meme-text").value || "").trim().slice(0, 220), submittedAt: Date.now() };
  if (state.online) {
    await set(roomRef(`submissions/${round}/${state.uid}`), payload);
  } else {
    state.roomData.submissions[round] = state.roomData.submissions[round] || {};
    state.roomData.submissions[round][state.uid] = payload;
  }
  playSfx("submit");
  $("btn-submit-meme").disabled = true;
  $("round-status").textContent = "Mème validé.";
}

async function moveToVote(roundNum) {
  if (state.online) {
    await update(roomRef("meta"), { phase: "vote", round: roundNum });
  } else {
    state.roomData.meta.phase = "vote";
    syncRoomState(state.roomData);
  }
}

function setupVote(roundNum) {
  clearInterval(state.timerInterval);
  const subs = state.roomData?.submissions?.[roundNum] || {};
  const entries = Object.entries(subs);
  if (state.voteIndex >= entries.length) state.voteIndex = 0;

  $("vote-round-label").textContent = `VOTE — MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("vote-progress").textContent = `${entries.length ? state.voteIndex + 1 : 0} / ${entries.length}`;
  $("btn-next-round").classList.toggle("hidden", !state.isHost);

  if (!entries.length) {
    $("vote-author").textContent = "Aucun mème soumis.";
    return;
  }

  const [authorId, meme] = entries[state.voteIndex];
  const author = state.roomData?.players?.[authorId] || { name: "Joueur", avatar: "assets/avatars/01.webp" };
  $("vote-author").innerHTML = `<img class="avatar-img" src="${encodeAssetUrl(author.avatar)}" alt="" /><span>${author.name}</span>`;
  renderMemeToCanvas($("vote-canvas"), meme.text, meme.photo);

  const isSelf = authorId === state.uid;
  $("btn-vote-like").disabled = isSelf;
  $("btn-vote-mid").disabled = isSelf;
  $("btn-vote-ntm").disabled = isSelf;
  $("vote-status").textContent = isSelf ? "Vote interdit sur ton propre mème." : "";
}

async function castVote(value, sfxKey) {
  const round = state.roomData?.meta?.round || 1;
  const entries = Object.entries(state.roomData?.submissions?.[round] || {});
  if (!entries.length) return;
  const [targetId] = entries[state.voteIndex];
  if (targetId === state.uid) return;

  if (state.online) {
    await set(roomRef(`votes/${round}/${state.uid}/${targetId}`), value);
  } else {
    state.roomData.votes[round] = state.roomData.votes[round] || {};
    state.roomData.votes[round][state.uid] = state.roomData.votes[round][state.uid] || {};
    state.roomData.votes[round][state.uid][targetId] = value;
  }
  playSfx(sfxKey);
  $("vote-status").textContent = "Vote enregistré.";
}

async function advanceFromVote() {
  const round = state.roomData?.meta?.round || 1;
  await recomputeScores();
  if (round < TOTAL_ROUNDS) {
    await startRound(round + 1);
  } else if (state.online) {
    await update(roomRef("meta"), { phase: "podium" });
  } else {
    state.roomData.meta.phase = "podium";
    syncRoomState(state.roomData);
  }
}

async function recomputeScores() {
  const players = state.roomData?.players || {};
  const totals = {};
  for (const id of Object.keys(players)) totals[id] = { score: 0, likes: 0, ntm: 0 };

  for (const roundVotes of Object.values(state.roomData?.votes || {})) {
    for (const targets of Object.values(roundVotes || {})) {
      for (const [targetId, val] of Object.entries(targets || {})) {
        if (!totals[targetId]) continue;
        totals[targetId].score += val;
        if (val === 1) totals[targetId].likes += 1;
        if (val === -1) totals[targetId].ntm += 1;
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
    for (const [id, stats] of Object.entries(totals)) {
      if (players[id]) Object.assign(players[id], stats);
    }
  }
}

function comparePlayers(a, b) {
  if (b[1].score !== a[1].score) return b[1].score - a[1].score;
  if (b[1].likes !== a[1].likes) return b[1].likes - a[1].likes;
  return a[1].ntm - b[1].ntm;
}

async function renderPodium() {
  const players = Object.entries(state.roomData?.players || {}).sort(comparePlayers);
  const top3 = $("podium-top3");
  top3.innerHTML = "";
  players.slice(0, 3).forEach(([, p], idx) => {
    const div = document.createElement("div");
    div.className = `podium-tile ${idx === 0 ? "rank-1" : ""}`;
    div.style.animationDelay = `${idx * 90}ms`;
    div.innerHTML = `
      <div class="hud-tag">#${idx + 1}</div>
      <img class="avatar-img" style="width:74px;height:74px;margin:12px auto;" src="${encodeAssetUrl(p.avatar)}" alt="" />
      <div><strong>${p.name}</strong></div>
      <div>${p.score} pts (${p.likes} likes / ${p.ntm} ntm)</div>
    `;
    top3.appendChild(div);
  });

  const lb = $("leaderboard");
  lb.innerHTML = "";
  for (const [, p] of players) {
    const li = document.createElement("li");
    li.textContent = `${p.name} — ${p.score} pts`;
    lb.appendChild(li);
  }

  const gallery = $("gallery-exports");
  gallery.innerHTML = "";
  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = 1080;
  tempCanvas.height = 1080;

  for (const [roundKey, roundSubs] of Object.entries(state.roomData?.submissions || {})) {
    for (const [authorId, meme] of Object.entries(roundSubs || {})) {
      const author = state.roomData?.players?.[authorId] || { name: "Joueur" };
      await renderMemeToCanvas(tempCanvas, meme.text, meme.photo);
      const dataUrl = tempCanvas.toDataURL("image/png");
      const filename = `sacre-meme-m${String(roundKey).padStart(2, "0")}-${author.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`;

      const item = document.createElement("div");
      item.className = "export-card";
      item.innerHTML = `
        <img src="${dataUrl}" alt="${filename}" />
        <a class="btn btn-ghost-dark" href="${dataUrl}" download="${filename}">TÉLÉCHARGER</a>
      `;
      gallery.appendChild(item);
    }
  }
}

function bindEvents() {
  $("btn-play").addEventListener("click", async () => {
    $("title-status").textContent = "Chargement...";
    try {
      await loadManifest();
      renderAvatarGrid();
    } catch {
      $("title-status").textContent = "Manifest introuvable.";
    }
    await initFirebase();
    $("title-screen").classList.add("hidden");
    $("app").classList.remove("hidden");
    showScreen("home");
    setMusicPhase("lobby");
  });

  $("btn-mute").addEventListener("click", () => {
    state.audio.muted = !state.audio.muted;
    $("btn-mute").textContent = state.audio.muted ? "SON OFF" : "SON ON";
    if (state.audio.muted) {
      stopAllMusicImmediate();
    } else {
      const prev = state.audio.currentPhase || "lobby";
      state.audio.currentPhase = null;
      setMusicPhase(prev);
    }
  });

  $("vol-music").addEventListener("input", (e) => {
    state.audio.musicVol = Number(e.target.value) / 100;
    applyMusicVolume();
  });

  $("vol-sfx").addEventListener("input", (e) => {
    state.audio.sfxVol = Number(e.target.value) / 100;
  });

  $("btn-create-room").addEventListener("click", createRoom);
  $("btn-join-room").addEventListener("click", () => joinRoom($("join-code").value));
  $("btn-back-home").addEventListener("click", () => showScreen("home"));
  $("btn-enter-lobby").addEventListener("click", enterLobby);

  $("btn-copy-code").addEventListener("click", () => navigator.clipboard?.writeText(state.roomCode || ""));
  $("btn-start-game").addEventListener("click", () => startRound(1));
  $("btn-close-room").addEventListener("click", async () => {
    if (state.online) await remove(roomRef());
    state.roomCode = null;
    showScreen("home");
  });

  $("meme-text").addEventListener("input", () => renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto));
  $("btn-reroll").addEventListener("click", rerollPhoto);
  $("btn-submit-meme").addEventListener("click", submitMeme);

  $("btn-vote-like").addEventListener("click", () => castVote(1, "voteLike"));
  $("btn-vote-mid").addEventListener("click", () => castVote(0, "voteMid"));
  $("btn-vote-ntm").addEventListener("click", () => castVote(-1, "voteNtm"));

  $("btn-vote-prev").addEventListener("click", () => {
    const subs = state.roomData?.submissions?.[state.roomData?.meta?.round || 1] || {};
    const len = Object.keys(subs).length;
    if (!len) return;
    state.voteIndex = (state.voteIndex - 1 + len) % len;
    setupVote(state.roomData.meta.round || 1);
  });

  $("btn-vote-next").addEventListener("click", () => {
    const subs = state.roomData?.submissions?.[state.roomData?.meta?.round || 1] || {};
    const len = Object.keys(subs).length;
    if (!len) return;
    state.voteIndex = (state.voteIndex + 1) % len;
    setupVote(state.roomData.meta.round || 1);
  });

  $("btn-next-round").addEventListener("click", advanceFromVote);
  $("btn-replay").addEventListener("click", async () => {
    if (state.online && state.isHost) {
      await update(roomRef("meta"), { phase: "lobby", round: 0, endsAt: 0 });
    } else {
      showScreen("lobby");
    }
  });
}

bindEvents();