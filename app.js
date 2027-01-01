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
const CROSSFADE_MS = 900;
const DEFAULT_AVATAR = "assets/avatars/01.webp";

const FALLBACK_MUSIC = {
  lobby: "audio/music/lobby.mp3",
  round: "audio/music/lobby.mp3",
  vote: "audio/music/vote.mp3",
  podium: "audio/music/vote.mp3"
};

const FALLBACK_SFX = {
  join: "audio/sfx/join.mp3",
  submit: "audio/sfx/submit.mp3",
  reroll: "audio/sfx/reroll.mp3",
  countdown: "audio/sfx/countdown.mp3",
  voteLike: "audio/sfx/vote-like.mp3",
  voteMid: "audio/sfx/vote-mid.mp3",
  voteNtm: "audio/sfx/vote-ntm.mp3",
  podium: "audio/sfx/podium.mp3"
};

const state = {
  manifest: null,
  uid: null,
  roomCode: null,
  isHost: false,
  online: false,
  db: null,
  roomUnsub: null,
  roomData: null,
  profile: { name: "", avatar: DEFAULT_AVATAR },
  roundPhoto: null,
  rerollsLeft: MAX_REROLLS,
  lastRoundSeen: 0,
  submittedRound: 0,
  voteIndex: 0,
  timerInterval: null,
  countdownPlayed: false,
  transitioningToVoteRound: 0,
  renderSeq: { round: 0, vote: 0 },
  audio: {
    muted: false,
    musicVol: 0.45,
    sfxVol: 0.8,
    currentPhase: null,
    slots: {
      A: createMusicSlot(),
      B: createMusicSlot()
    },
    activeSlot: "A"
  }
};

function createMusicSlot() {
  const el = new Audio();
  el.preload = "auto";
  return { el, isStream: false, fadeRaf: null };
}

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
  if (!target) return;
  target.classList.remove("hidden");
  void target.offsetWidth;
  target.classList.add("screen--in");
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
    img.onload = () => {
      fallback.classList.add("hidden");
      img.classList.remove("hidden");
    };
    img.onerror = tryNext;
    img.src = encodeAssetUrl(candidate);
  };

  tryNext();
}

async function loadManifest() {
  const res = await fetch("assets/manifest.json", { cache: "no-store" });
  if (!res.ok) throw new Error("Manifest introuvable");
  state.manifest = await res.json();
  setTitleImageWithFallback([
    state.manifest.titleImage,
    "assets/title.png",
    "assets/title.webp"
  ]);
}

function getMusicEntry(phase) {
  const m = state.manifest;
  return (
    m?.audio?.music?.[phase] ??
    m?.music?.[phase] ??
    FALLBACK_MUSIC[phase] ??
    null
  );
}

function getSfxSrc(key) {
  const m = state.manifest;
  const val = m?.audio?.sfx?.[key] ?? m?.sfx?.[key] ?? FALLBACK_SFX[key] ?? null;
  if (!val) return null;
  return typeof val === "string" ? val : val.src || null;
}

function cancelSlotFade(slot) {
  if (slot.fadeRaf) {
    cancelAnimationFrame(slot.fadeRaf);
    slot.fadeRaf = null;
  }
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
    if (t < 1) {
      slot.fadeRaf = requestAnimationFrame(step);
    } else {
      slot.fadeRaf = null;
      if (onComplete) onComplete();
    }
  };
  slot.fadeRaf = requestAnimationFrame(step);
}

function stopAllMusicImmediate() {
  for (const key of ["A", "B"]) {
    const slot = state.audio.slots[key];
    setSlotGain(slot, 0);
    slot.el.pause();
    if (slot.isStream) {
      slot.el.removeAttribute("src");
      slot.el.load();
    }
  }
}

function playSfx(key) {
  if (state.audio.muted) return;
  const src = getSfxSrc(key);
  if (!src) return;
  const fallback = FALLBACK_SFX[key];
  const el = new Audio(encodeAssetUrl(src));
  el.volume = state.audio.sfxVol;
  if (fallback && fallback !== src) {
    el.addEventListener(
      "error",
      () => {
        const retry = new Audio(encodeAssetUrl(fallback));
        retry.volume = state.audio.sfxVol;
        retry.play().catch(() => {});
      },
      { once: true }
    );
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
  const primarySrc = isStream
    ? entry.src
    : encodeAssetUrl(typeof entry === "string" ? entry : entry.src);
  const fallbackSrc = isStream
    ? encodeAssetUrl(entry.fallback || FALLBACK_MUSIC.lobby)
    : FALLBACK_MUSIC[phase]
      ? encodeAssetUrl(FALLBACK_MUSIC[phase])
      : null;

  nextSlot.isStream = isStream;
  nextSlot.el.loop = !isStream;
  setSlotGain(nextSlot, 0);

  const startPlayback = (srcToUse, triedFallback) => {
    nextSlot.el.onerror = null;
    nextSlot.el.addEventListener(
      "error",
      () => {
        if (!triedFallback && fallbackSrc && fallbackSrc !== srcToUse) {
          startPlayback(fallbackSrc, true);
        }
      },
      { once: true }
    );
    nextSlot.el.src = srcToUse;
    nextSlot.el.load();
    nextSlot.el
      .play()
      .then(() => {
        rampSlotGain(nextSlot, state.audio.musicVol, CROSSFADE_MS);
      })
      .catch(() => {
        if (!triedFallback && fallbackSrc && fallbackSrc !== srcToUse) {
          startPlayback(fallbackSrc, true);
        }
      });
  };

  startPlayback(primarySrc, false);

  if (!prevSlot.el.paused) {
    rampSlotGain(prevSlot, 0, CROSSFADE_MS, () => {
      prevSlot.el.pause();
      if (prevSlot.isStream) {
        prevSlot.el.removeAttribute("src");
        prevSlot.el.load();
      }
    });
  }
}

function applyMusicVolume() {
  if (state.audio.muted) return;
  const active = state.audio.slots[state.audio.activeSlot];
  setSlotGain(active, state.audio.musicVol);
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
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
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
  };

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

  ctx.font = `900 ${bestSize}px Impact, "Anton", sans-serif`;
  ctx.fillStyle = "#0c0d10";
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
    if (img) {
      ctx.drawImage(img, 0, topHeight, size, photoHeight);
    } else {
      ctx.fillStyle = "#e7e4dc";
      ctx.fillRect(0, topHeight, size, photoHeight);
    }
  }

  ctx.fillStyle = "#0c0d10";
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
  const avatars = state.manifest?.avatars?.length ? state.manifest.avatars : [DEFAULT_AVATAR];
  if (!avatars.includes(state.profile.avatar)) {
    state.profile.avatar = avatars[0];
  }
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
  $("home-status").textContent = "";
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
  $("home-status").textContent = "";
  state.roomCode = clean;
  showScreen("profile");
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
    await set(pRef, {
      name: state.profile.name,
      avatar: state.profile.avatar,
      score: 0,
      likes: 0,
      ntm: 0
    });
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
    playSfx("join");
    syncRoomState(state.roomData);
  }
  showScreen("lobby");
}

function subscribeRoom() {
  if (state.roomUnsub) {
    state.roomUnsub();
    state.roomUnsub = null;
  }
  state.roomUnsub = onValue(roomRef(), (snap) => {
    const data = snap.val();
    if (!data) return;
    state.roomData = data;
    syncRoomState(data);
  });
}

function allPlayersSubmitted(data, roundNum) {
  const playerIds = Object.keys(data.players || {});
  if (!playerIds.length) return false;
  const subs = data.submissions?.[roundNum] || {};
  return playerIds.every((pid) => Boolean(subs[pid]));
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
    li.innerHTML = `<img class="avatar-img" src="${encodeAssetUrl(p.avatar || DEFAULT_AVATAR)}" alt="" /><span>${p.name}</span>`;
    list.appendChild(li);
  }

  $("btn-start-game").classList.toggle("hidden", !state.isHost);
  $("btn-close-room").classList.toggle("hidden", !state.isHost);

  const phase = meta.phase || "lobby";
  const roundNum = meta.round || 1;

  if (phase === "round" && state.isHost && allPlayersSubmitted(data, roundNum)) {
    if (state.transitioningToVoteRound !== roundNum) {
      state.transitioningToVoteRound = roundNum;
      clearInterval(state.timerInterval);
      moveToVote(roundNum).catch(() => {
        state.transitioningToVoteRound = 0;
      });
    }
    return;
  }

  if (phase === "lobby") {
    state.transitioningToVoteRound = 0;
    clearInterval(state.timerInterval);
    setMusicPhase("lobby");
    showScreen("lobby");
  } else if (phase === "round") {
    setMusicPhase("round");
    setupRound(roundNum, meta.endsAt || Date.now() + ROUND_SECONDS * 1000);
    showScreen("round");
  } else if (phase === "vote") {
    state.transitioningToVoteRound = 0;
    setMusicPhase("vote");
    setupVote(roundNum);
    showScreen("vote");
  } else if (phase === "podium") {
    state.transitioningToVoteRound = 0;
    clearInterval(state.timerInterval);
    setMusicPhase("podium");
    playSfx("podium");
    renderPodium();
    showScreen("podium");
  }
}

async function startRound(roundNum) {
  state.transitioningToVoteRound = 0;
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
    state.submittedRound = 0;
    state.rerollsLeft = MAX_REROLLS;
    state.roundPhoto = pickRandomPhoto();
    state.countdownPlayed = false;
    $("meme-text").value = "";
    $("btn-reroll").disabled = false;
    $("btn-submit-meme").disabled = false;
    $("round-status").textContent = "";
  }

  const alreadySubmitted = state.submittedRound === roundNum;
  $("btn-submit-meme").disabled = alreadySubmitted;
  $("round-label").textContent = `MANCHE ${roundNum} / ${TOTAL_ROUNDS}`;
  $("reroll-counter").textContent = `RELANCES ${state.rerollsLeft}/${MAX_REROLLS}`;
  renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");

  clearInterval(state.timerInterval);
  const clock = $("round-timer");
  const updateClock = async () => {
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
      if (state.isHost && state.transitioningToVoteRound !== roundNum) {
        state.transitioningToVoteRound = roundNum;
        await moveToVote(roundNum);
      }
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
  if (box) {
    box.classList.remove("meme-box--reroll");
    void box.offsetWidth;
    box.classList.add("meme-box--reroll");
  }

  await renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");
}

async function submitMeme() {
  const round = state.roomData?.meta?.round || 1;
  const payload = {
    photo: state.roundPhoto,
    text: ($("meme-text").value || "").trim().slice(0, 220),
    submittedAt: Date.now()
  };
  if (state.online) {
    await set(roomRef(`submissions/${round}/${state.uid}`), payload);
  } else {
    state.roomData.submissions[round] = state.roomData.submissions[round] || {};
    state.roomData.submissions[round][state.uid] = payload;
  }
  state.submittedRound = round;
  playSfx("submit");
  $("btn-submit-meme").disabled = true;
  $("round-status").textContent = "Mème validé.";

  if (!state.online && state.isHost && state.roomData && allPlayersSubmitted(state.roomData, round)) {
    clearInterval(state.timerInterval);
    await moveToVote(round);
  }
}

async function moveToVote(roundNum) {
  state.voteIndex = 0;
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
    $("btn-vote-like").disabled = true;
    $("btn-vote-mid").disabled = true;
    $("btn-vote-ntm").disabled = true;
    return;
  }

  const [authorId, meme] = entries[state.voteIndex];
  const author = state.roomData?.players?.[authorId] || { name: "Joueur", avatar: DEFAULT_AVATAR };
  $("vote-author").innerHTML = `<img class="avatar-img" src="${encodeAssetUrl(author.avatar || DEFAULT_AVATAR)}" alt="" /><span>${author.name}</span>`;
  renderMemeToCanvas($("vote-canvas"), meme.text, meme.photo, "vote");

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
      <div class="hud-pill">#${idx + 1}</div>
      <img class="avatar-img" style="width:74px;height:74px;margin:12px auto;" src="${encodeAssetUrl(p.avatar || DEFAULT_AVATAR)}" alt="" />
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
      const slug = author.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "joueur";
      const filename = `sacre-meme-m${String(roundKey).padStart(2, "0")}-${slug}.png`;

      const item = document.createElement("div");
      item.className = "export-card";
      item.innerHTML = `
        <img src="${dataUrl}" alt="${filename}" />
        <a class="btn btn-outline" href="${dataUrl}" download="${filename}">TÉLÉCHARGER</a>
      `;
      gallery.appendChild(item);
    }
  }
}

function bindEvents() {
  $("btn-play").addEventListener("click", async () => {
    $("btn-play").disabled = true;
    $("title-status").textContent = "Chargement...";
    try {
      await loadManifest();
      renderAvatarGrid();
    } catch {
      $("title-status").textContent = "";
      renderAvatarGrid();
    }
    await initFirebase();
    $("title-screen").classList.add("hidden");
    $("app").classList.remove("hidden");
    showScreen("home");
    setMusicPhase("lobby", { force: true });
  });

  $("btn-mute").addEventListener("click", () => {
    state.audio.muted = !state.audio.muted;
    $("btn-mute").textContent = state.audio.muted ? "SON : OFF" : "SON : ON";
    if (state.audio.muted) {
      stopAllMusicImmediate();
    } else {
      const prev = state.audio.currentPhase || "lobby";
      setMusicPhase(prev, { force: true });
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
  $("join-code").addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinRoom($("join-code").value);
  });

  $("btn-back-home").addEventListener("click", () => showScreen("home"));
  $("btn-enter-lobby").addEventListener("click", enterLobby);

  $("btn-copy-code").addEventListener("click", () => navigator.clipboard?.writeText(state.roomCode || ""));
  $("btn-start-game").addEventListener("click", () => startRound(1));

  $("btn-close-room").addEventListener("click", async () => {
    if (state.roomUnsub) {
      state.roomUnsub();
      state.roomUnsub = null;
    }
    clearInterval(state.timerInterval);
    if (state.online && state.roomCode) {
      await remove(roomRef()).catch(() => {});
    }
    state.roomCode = null;
    $("room-badge").classList.add("hidden");
    showScreen("home");
  });

  $("meme-text").addEventListener("input", () => {
    renderMemeToCanvas($("meme-canvas"), $("meme-text").value, state.roundPhoto, "round");
  });

  $("btn-reroll").addEventListener("click", rerollPhoto);
  $("btn-submit-meme").addEventListener("click", submitMeme);

  $("btn-vote-like").addEventListener("click", () => castVote(1, "voteLike"));
  $("btn-vote-mid").addEventListener("click", () => castVote(0, "voteMid"));
  $("btn-vote-ntm").addEventListener("click", () => castVote(-1, "voteNtm"));

  const cycleVote = (delta) => {
    const subs = state.roomData?.submissions?.[state.roomData?.meta?.round || 1] || {};
    const len = Object.keys(subs).length;
    if (!len) return;
    state.voteIndex = (state.voteIndex + delta + len) % len;
    setupVote(state.roomData.meta.round || 1);
  };

  $("btn-vote-prev").addEventListener("click", () => cycleVote(-1));
  $("btn-vote-next").addEventListener("click", () => cycleVote(1));
  $("btn-next-round").addEventListener("click", advanceFromVote);

  $("btn-replay").addEventListener("click", async () => {
    state.lastRoundSeen = 0;
    state.submittedRound = 0;
    state.voteIndex = 0;
    state.transitioningToVoteRound = 0;
    if (state.online && state.isHost) {
      await update(roomRef("meta"), { phase: "lobby", round: 0, endsAt: 0 });
    } else {
      showScreen("lobby");
    }
  });
}

bindEvents();