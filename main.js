// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kyosuke Ishikawa
// VW-200 Pseudo Emulator (Web) — UI layer.
// Loads a user-supplied .psa program and runs it on the S1C88 core
// (cpu.js) + VW-200 machine (machine.js). No program is bundled.
"use strict";

const VW200EMU_VERSION = "0.1.0";
const SRAM_LO = 0x100000, SRAM_HI = 0x120000;

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}

// ---------- key definitions: [label, KCD, KSC, cssClass] ----------
const K = {
  onoff:["ON/OFF",0x00,KSC.ONOFF], fn:["Fn",0x00,KSC.FN], time:["TIME",KCD.TIME,0xFF],
  mminus:["M−",KCD.MMINUS,0xFF], mplus:["M+",KCD.MPLUS,0xFF],
  sound:["SOUND",0x00,0xFF], exit:["EXIT",0x00,0xFF],
  k7:["7",0x37,KSC.K7], k8:["8",0x38,KSC.K8], k9:["9",0x39,KSC.K9],
  div:["÷",0x2F,KSC.DIV], cce:["C/CE",KCD.CCE,KSC.CCE],
  k4:["4",0x34,KSC.K4], k5:["5",0x35,KSC.K5], k6:["6",0x36,KSC.K6],
  mul:["×",0x2A,KSC.MUL], pct:["%",0x25,KSC.PERCENT],
  k1:["1",0x31,KSC.K1], k2:["2",0x32,KSC.K2], k3:["3",0x33,KSC.K3],
  minus:["−",0x2D,KSC.MINUS], dot:[".",0x2E,KSC.DOT],
  k0:["0",0x30,KSC.K0], eq:["=",0x3D,KSC.EQUAL], plus:["+",0x2B,KSC.PLUS],
  ins:["INS",KCD.INSERT,0xFF], del:["DEL",KCD.DELETE,0xFF],
  cm:["CM",KCD.CM,0xFF], rm:["RM",KCD.RM,0xFF],
  up:["▲",KCD.UP,KSC.UP], down:["▼",KCD.DOWN,KSC.DOWN],
  left:["◀",KCD.LEFT,KSC.LEFT], right:["▶",KCD.RIGHT,KSC.RIGHT],
  ok:["OK",KCD.OK,KSC.OK],
};
// 8-column grid, same arrangement as the Tab5 build; null = empty cell.
// Direction cross (cols 4-6, rows 0-2) with OK in the centre.
const GRID = [
  "k7","k8","k9","div", null,"up",null,"cce",
  "k4","k5","k6","mul","left","ok","right","pct",
  "k1","k2","k3","minus",null,"down",null,"dot",
  "k0","eq","plus","ins","del","cm","rm",null,
];
const DARK = new Set(["k0","k1","k2","k3","k4","k5","k6","k7","k8","k9",
                      "up","down","left","right"]);
const STRIP = ["onoff","fn","time","mminus","mplus","sound","exit"];

let machine = null, cpu = null, status = "idle";
let progName = "", progText = "", sramDirty = false;

function sramKey() { return "vw200emu_sram_" + progName; }

function boot() {
  machine = new VW200();
  machine.loadFontRom(b64ToBytes(FONTROM_B64));
  // restore this program's SRAM first, then load the .psa over it
  // (program code always fresh; save data outside the image survives)
  try {
    const saved = localStorage.getItem(sramKey());
    if (saved) {
      const bytes = b64ToBytes(saved);
      if (bytes.length === SRAM_HI - SRAM_LO) machine.mem.set(bytes, SRAM_LO);
    }
  } catch (e) { /* storage unavailable */ }
  machine.loadPSA(progText);
  machine.setupSystem();
  cpu = new S1C88(machine);
  machine.startProgram(cpu);
  const origWrite = machine.write.bind(machine);
  machine.write = function (pa, v) {
    if (pa >= SRAM_LO && pa < SRAM_HI) sramDirty = true;
    return origWrite(pa, v);
  };
  machine.onSound = soundSet;
  machine.onBeep = beepPlay;
  status = "ok"; sramDirty = false;
  document.getElementById("progname").textContent = progName + "  (v" + VW200EMU_VERSION + ")";
  hideOverlay();
  render();
}

function saveSram() {
  if (!machine || !sramDirty || !progName) return;
  try {
    localStorage.setItem(sramKey(), bytesToB64(machine.mem.subarray(SRAM_LO, SRAM_HI)));
    sramDirty = false;
  } catch (e) { /* ignore */ }
}
setInterval(saveSram, 4000);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveSram(); });
window.addEventListener("beforeunload", saveSram);

function exitToSelector(msg) {
  saveSram();
  status = "idle"; machine = null; cpu = null;
  document.getElementById("progname").textContent = "";
  showOverlay(msg || ".psa ファイルを選ぶか、<br>この画面にドラッグ＆ドロップしてください");
}

// ---------- LCD ----------
const lcdCtx = document.getElementById("lcd").getContext("2d");
const imgData = lcdCtx.createImageData(200, 320);
function render() {
  if (!machine) return;
  const px = machine.renderLCD();
  const d = imgData.data;
  for (let i = 0, n = px.length; i < n; i++) {
    const v = px[i] ? 0 : 255, o = i * 4;
    d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
  }
  lcdCtx.putImageData(imgData, 0, 0);
}

// ---------- main loop: effective ~1 MHz, calibrated with the Tab5 build ----------
let lastT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  let elapsed = now - lastT;
  lastT = now;
  if (elapsed < 0) elapsed = 0;
  if (elapsed > 60) elapsed = 60;
  if (!machine) return;
  if (status === "waiting" || status === "blocked-key") machine.nowMs += elapsed;
  if (status !== "exited" && status !== "halted")
    status = machine.run(Math.max(1, Math.round(elapsed * 1000)));
  if (machine.lcdDirty) { render(); machine.lcdDirty = false; }
  if (status === "exited" || status === "halted")
    exitToSelector("プログラムが終了しました<br>別の .psa を選んでください");
}
requestAnimationFrame(frame);

// ---------- input ----------
function press(name, repeat) {
  if (name === "exit") { if (machine) exitToSelector(); return; }
  if (name === "sound") { toggleSound(); return; }
  const k = K[name];
  if (!k || !machine) return;
  if (k[2] !== 0xFF) machine.heldKsc.add(k[2]);
  if (k[1]) machine.heldKcd.add(k[1]);
  if (!repeat && k[1]) machine.queueKey(k[1]);
  ensureAudio();
}
function release(name) {
  const k = K[name];
  if (!k || !machine) return;
  machine.heldKsc.delete(k[2]);
  machine.heldKcd.delete(k[1]);
}

const KEYBOARD = {
  ArrowUp:"up", ArrowDown:"down", ArrowLeft:"left", ArrowRight:"right",
  Enter:"ok", "=":"eq", Escape:"cce", c:"cce", C:"cce",
  "0":"k0","1":"k1","2":"k2","3":"k3","4":"k4","5":"k5","6":"k6","7":"k7","8":"k8","9":"k9",
  "%":"pct", ".":"dot", "+":"plus", "-":"minus", "*":"mul", "/":"div",
};
window.addEventListener("keydown", (e) => {
  const name = KEYBOARD[e.key];
  if (!name) return;
  e.preventDefault(); press(name, e.repeat); markActive(name, true);
});
window.addEventListener("keyup", (e) => {
  const name = KEYBOARD[e.key];
  if (!name) return;
  e.preventDefault(); release(name); markActive(name, false);
});

const btnByName = {};
function markActive(name, on) {
  const b = btnByName[name];
  if (b) b.classList.toggle("active", on);
}
function makeButton(name, parent) {
  const b = document.createElement("button");
  const label = K[name][0];
  if (["up","down","left","right"].includes(name)) {
    const tri = document.createElement("span");
    tri.className = "tri " + name[0];
    b.appendChild(tri);
  } else b.textContent = label;
  b.className = name === "ok" ? "okkey" : (DARK.has(name) ? "dark" : "light");
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); b.classList.add("active"); press(name, false); });
  const up = (e) => { e.preventDefault(); b.classList.remove("active"); release(name); };
  b.addEventListener("pointerup", up);
  b.addEventListener("pointerleave", up);
  b.addEventListener("pointercancel", up);
  b.addEventListener("contextmenu", (e) => e.preventDefault());
  parent.appendChild(b);
  btnByName[name] = b;
  return b;
}
const stripEl = document.getElementById("strip");
for (const name of STRIP) makeButton(name, stripEl);
const keysEl = document.getElementById("keys");
for (const name of GRID) {
  if (!name) { keysEl.appendChild(document.createElement("span")); continue; }
  makeButton(name, keysEl);
}
// circular disc behind the direction cross, sized to its outer extent
function placeDisc() {
  let disc = keysEl.querySelector(".disc");
  if (!disc) { disc = document.createElement("div"); disc.className = "disc"; keysEl.prepend(disc); }
  const up = btnByName.up.getBoundingClientRect(), down = btnByName.down.getBoundingClientRect();
  const left = btnByName.left.getBoundingClientRect(), right = btnByName.right.getBoundingClientRect();
  const box = keysEl.getBoundingClientRect();
  const cx = (left.left + right.right) / 2 - box.left;
  const cy = (up.top + down.bottom) / 2 - box.top;
  const r = Math.max(right.right - left.left, down.bottom - up.top) / 2 + 3;
  disc.style.left = (cx - r) + "px"; disc.style.top = (cy - r) + "px";
  disc.style.width = disc.style.height = (r * 2) + "px";
}
window.addEventListener("resize", placeDisc);
placeDisc();

// ---------- file loading ----------
const overlay = document.getElementById("overlay");
function showOverlay(html) {
  document.getElementById("overlay-msg").innerHTML = html;
  overlay.style.display = "flex";
}
function hideOverlay() { overlay.style.display = "none"; }

async function loadFile(file) {
  if (!file) return;
  const text = await file.text();
  if (!/^S[123]/m.test(text)) {
    showOverlay("これは .psa（S-record）ファイルではないようです<br>別のファイルを選んでください");
    return;
  }
  saveSram();
  progName = file.name;
  progText = text;
  boot();
}
const fileInput = document.getElementById("file");
document.getElementById("btn-open").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => { loadFile(fileInput.files[0]); fileInput.value = ""; });
window.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragover"); });
window.addEventListener("dragleave", () => document.body.classList.remove("dragover"));
window.addEventListener("drop", (e) => {
  e.preventDefault(); document.body.classList.remove("dragover");
  loadFile(e.dataTransfer.files[0]);
});

// ---------- sound (WebAudio) ----------
let audioCtx = null, toneOsc = null, toneGain = null, soundEnabled = true;
function ensureAudio() {
  if (!soundEnabled) return;
  if (!audioCtx) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      toneOsc = audioCtx.createOscillator();
      toneOsc.type = "square";
      toneGain = audioCtx.createGain();
      toneGain.gain.value = 0;
      toneOsc.connect(toneGain).connect(audioCtx.destination);
      toneOsc.start();
    } catch (e) { audioCtx = null; }
  }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
}
function soundSet(freq, on) {
  if (!audioCtx || !toneGain) return;
  const t = audioCtx.currentTime;
  if (on && freq > 0 && soundEnabled) {
    toneOsc.frequency.setValueAtTime(Math.min(freq, 12000), t);
    toneGain.gain.setTargetAtTime(0.035, t, 0.005);
  } else toneGain.gain.setTargetAtTime(0, t, 0.005);
}
function beepPlay(kind) {
  if (!audioCtx || !soundEnabled) return;
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
  osc.type = "square";
  osc.frequency.value = kind === "click" ? 3000 : 2000;
  g.gain.setValueAtTime(0.03, t);
  g.gain.setTargetAtTime(0, t, kind === "click" ? 0.01 : 0.03);
  osc.connect(g).connect(audioCtx.destination);
  osc.start(t); osc.stop(t + (kind === "click" ? 0.04 : 0.09));
}
const btnSound = document.getElementById("btn-sound");
function toggleSound() {
  soundEnabled = !soundEnabled;
  btnSound.textContent = "サウンド: " + (soundEnabled ? "ON" : "OFF");
  if (!soundEnabled) soundSet(0, false); else ensureAudio();
}
btnSound.addEventListener("click", toggleSound);

// ---------- controls ----------
document.getElementById("btn-reboot").addEventListener("click", () => {
  if (!progText) return;
  saveSram(); boot();
});
document.getElementById("btn-wipe").addEventListener("click", () => {
  if (!progName) return;
  if (confirm(progName + " のセーブデータを消去しますか？")) {
    try { localStorage.removeItem(sramKey()); } catch (e) { /* ignore */ }
    sramDirty = false;
    if (progText) boot();
  }
});
