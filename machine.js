// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kyosuke Ishikawa
// IBM ChipCard VW-200 machine emulation: memory map, LCD controller, I/O, system API (HLE).
// Physical map (VW200.DOC):
//   0x000000-0x002FFF internal ROM (system)   0x00F000-0x00F0FF internal RAM (sysvars)
//   0x00FF00-0x00FFFF CPU I/O                 0x080000-0x0BFFFF LCD controller
//   0x0C0000-0x0DFFFF EEPROM (API vectors at 0xC0800)
//   0x100000-0x11FFFF SRAM (PSA loaded here)  0x180000-0x1FFFFF FONT ROM
"use strict";

const API_TRAP_BASE = 0x0200;      // logical addr of API stub N = base + N*2 (common area)
const EXIT_TRAP = 0x01FE;          // logical addr: exit-to-system trap
const API_NAMES = {1:'PowerOff',2:'PowerSaveLock',3:'PowerSaveUnlock',4:'WaitState',5:'Refresh',6:'Screen',
7:'PutChar',8:'PutChar2',9:'PutStr',10:'PutStr2',11:'PutNum',12:'PutNum2',13:'Indicator',14:'InKey',
15:'InKeyWait',16:'SenseKey',17:'ReadKey',18:'Input',19:'Input2',20:'GetChar',21:'GetChar2',
22:'ClearScreen',23:'CursorOn',24:'CursorOff',25:'Locate',26:'GetPos',31:'KeyMode',32:'SetKeyMap',
33:'Beep',34:'Click',35:'Sound',37:'DialTone',38:'Dial',44:'GPset',45:'GPoint',46:'SetTime',
47:'GetTime',48:'SetDate',49:'GetDate',50:'DayOfWeek',51:'Random',52:'Wait',53:'SetWaitTimer',54:'GetWaitTimer'};

// KCD (InKey) codes
const KCD = { NONE:0x00, DELETE:0x05, INSERT:0x06, CCE:0x08, RM:0x09, MMINUS:0x0A, CM:0x0B, MPLUS:0x0C,
  OK:0x0D, TIME:0x10, UP:0x1C, DOWN:0x1D, RIGHT:0x1E, LEFT:0x1F };
// KSC (ReadKey scan) codes
const KSC = { NONE:0xFF, ONOFF:0, K5:1, K6:2, K7:3, K8:4, K9:5, LEFT:6, UP:7, FN:8, K0:9, K1:10, K2:11,
  K3:12, K4:13, DOWN:14, RIGHT:15, DIV:16, MUL:17, PLUS:18, MINUS:19, PERCENT:20, DOT:21, CCE:22, EQUAL:23, OK:23 };

class VW200 {
  constructor() {
    this.mem = new Uint8Array(0x200000);
    this.cpu = null;
    // LCD controller state
    this.lcdRam = new Uint8Array(2 * 20 * 200); // [chip][page][col]
    this.pageU = 0; this.pageL = 0; this.lcdDir = 0;
    this.lcdDirty = true;
    // API / system state
    this.screenMode = 0; // SCR_TC100
    this.curX = 0; this.curY = 0;
    this.keyMode = 0; this.keyMap = 0;
    this.waitState = 0;
    this.powerSaveDepth = 0;
    this.waitTimerDeadline = 0; // virtual ms
    this.nowMs = 0;             // virtual clock (ms)
    this.waitUntilMs = 0;       // Wait API: CPU paused until this virtual time
    this.exited = false;
    this.blockedOnKey = false;
    // input
    this.keyQueue = [];         // KCD codes queued for InKey/InKeyWait
    this.heldKsc = new Set();   // KSC codes currently held (ReadKey)
    this.heldKcd = new Set();   // KCD codes currently held (SenseKey)
    // sound
    this.sndFreq = 0; this.sndOn = false;
    this.onSound = null;        // callback(freqHz, on)
    this.onBeep = null;         // callback(kind)
    // logging
    this.apiLog = [];
    this.logApi = false;
    // internal RAM sysvars helper
    this.sysvar = (addr) => 0xF000 + addr;
  }

  loadFontRom(bytes) { this.mem.set(bytes.subarray(0, 0x80000), 0x180000); }

  loadPSA(text) {
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (!s.startsWith('S')) continue;
      const t = s[1];
      if (t !== '1' && t !== '2' && t !== '3') continue;
      const cnt = parseInt(s.slice(2, 4), 16);
      const alen = { '1': 2, '2': 3, '3': 4 }[t];
      const addr = parseInt(s.slice(4, 4 + alen * 2), 16);
      const n = cnt - alen - 1;
      for (let i = 0; i < n; i++) {
        this.mem[addr + i] = parseInt(s.slice(4 + alen * 2 + i * 2, 6 + alen * 2 + i * 2), 16);
      }
    }
  }

  setupSystem() {
    // API vector table at 0xC0800: entry N (1..54) -> trap stub address
    for (let n = 1; n <= 54; n++) {
      const v = API_TRAP_BASE + n * 2;
      this.mem[0xC0800 + n * 2] = v & 0xFF;
      this.mem[0xC0800 + n * 2 + 1] = (v >> 8) & 0xFF;
    }
    // software-interrupt vectors (page 0, 0x26..0xFF): default to exit trap
    for (let a = 0x26; a <= 0xFF; a += 2) {
      this.mem[a] = EXIT_TRAP & 0xFF;
      this.mem[a + 1] = (EXIT_TRAP >> 8) & 0xFF;
    }
    // sysvars: date/time from host clock
    const now = new Date();
    const days = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(1995, 0, 1)) / 86400000);
    this.mem[0xF000] = days & 0xFF; this.mem[0xF001] = (days >> 8) & 0xFF;
    this.mem[0xF002] = now.getHours(); this.mem[0xF003] = now.getMinutes(); this.mem[0xF004] = now.getSeconds();
    this.mem[0xF017] = (Math.random() * 256) | 0; // RandSeed
  }

  startProgram(cpu) {
    this.cpu = cpu;
    const bank = this.mem[0x100210];
    const addr = this.mem[0x100211] | (this.mem[0x100212] << 8);
    const flag = this.mem[0x100213];
    cpu.reset();
    cpu.cb = bank; cpu.nb = bank; cpu.pc = addr;
    cpu.sp = 0xF100;
    // The BIOS enters user programs with EP=0x10 (ambient data page = user SRAM).
    // ChipRouge relies on this: its tile-draw routine stores through [HL]
    // without setting EP, expecting the virtual screen at 0x10B5CC.
    cpu.ep = 0x10; cpu.xp = 0; cpu.yp = 0; cpu.br = 0; cpu.sc = 0;
    this.exited = false;
    return { bank, addr, flag };
  }

  // ---- bus ----
  read(pa) {
    if (pa >= 0x80000 && pa < 0x80200) {
      const chip = (pa >> 8) & 1, col = pa & 0xFF;
      if (col >= 200) return 0;
      const page = chip === 0 ? this.pageU : this.pageL;
      return this.lcdRam[(chip * 20 + page) * 200 + col];
    }
    if (pa === 0xA0000) return this.pageU;
    if (pa === 0xA0001) return this.pageL;
    if (pa === 0xA0002) return this.lcdDir;
    return this.mem[pa];
  }
  write(pa, v) {
    v &= 0xFF;
    if (pa >= 0x80000 && pa < 0x80200) {
      const chip = (pa >> 8) & 1, col = pa & 0xFF;
      if (col < 200) {
        const page = chip === 0 ? this.pageU : this.pageL;
        this.lcdRam[(chip * 20 + page) * 200 + col] = v;
        this.lcdDirty = true;
      }
      return;
    }
    if (pa === 0xA0000) { this.pageU = v % 20; return; }
    if (pa === 0xA0001) { this.pageL = v % 20; return; }
    if (pa === 0xA0002) { this.lcdDir = v; return; }
    this.mem[pa] = v;
    if (pa === 0xFF33) { // sound pitch (timer reload low)
      this.sndFreq = v ? Math.round(48000 / v) : 0;
      if (this.onSound) this.onSound(this.sndFreq, this.sndOn);
    }
    if (pa === 0xFF23) { // sound/timer control: bit7 = sound enable (per game driver)
      const on = (v & 0x80) !== 0;
      if (on !== this.sndOn) { this.sndOn = on; if (this.onSound) this.onSound(this.sndFreq, on); }
    }
  }

  // render LCD RAM into a 200x320 bit array (1 = dark pixel). Returns Uint8Array(200*320).
  renderLCD() {
    const out = new Uint8Array(200 * 320);
    const flip = (this.lcdDir & 0x80) !== 0;
    for (let chip = 0; chip < 2; chip++) {
      for (let page = 0; page < 20; page++) {
        for (let col = 0; col < 200; col++) {
          const b = this.lcdRam[(chip * 20 + page) * 200 + col];
          if (!b) continue;
          const x = flip ? 199 - col : col;
          const y0 = chip * 160 + page * 8;
          for (let bit = 0; bit < 8; bit++) {
            if (b & (0x80 >> bit)) out[(y0 + bit) * 200 + x] = 1; // D7 = top
          }
        }
      }
    }
    return out;
  }

  // ---- text screen (for API PutChar/PutStr HLE) ----
  textGeom() {
    // returns {cols, rows, cw, ch} in character cells & pixel size for double-byte chars
    switch (this.screenMode) {
      case 1: return { cols: 12, rows: 20, cw: 16, ch: 16, horiz: false }; // V16
      case 2: return { cols: 20, rows: 12, cw: 16, ch: 16, horiz: true };  // H16
      case 3: return { cols: 12, rows: 17, cw: 16, ch: 18, horiz: false }; // V18
      case 4: return { cols: 20, rows: 11, cw: 16, ch: 18, horiz: true };  // H18
      default: return { cols: 12, rows: 20, cw: 16, ch: 16, horiz: false };
    }
  }
  // draw one glyph (SJIS code or single byte) at cell (cx, cy); returns advance in cells (1 or 2 halfwidth units)
  drawChar(code, cx, cy) {
    const g = this.textGeom();
    const px = cx * (g.cw / 2), py = cy * g.ch;
    let glyph, w;
    if (code >= 0x100) { // double-byte SJIS: 16x16 from font ROM via game algorithm mirror
      glyph = this.fontGlyphKanji(code); w = 16;
    } else {
      glyph = this.fontGlyphAscii(code); w = 8;
    }
    if (!glyph) return w / 8;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < w; x++) {
        const byte = glyph[y * (w / 8) + (x >> 3)];
        if (byte & (0x80 >> (x & 7))) this.plotPx(px + x, py + y);
      }
    }
    this.lcdDirty = true;
    return w / 8;
  }
  plotPx(x, y) {
    // native panel coords -> LCD RAM (U: y<160, L: y>=160), no rotation for vertical modes
    if (x < 0 || x >= 200 || y < 0 || y >= 320) return;
    const chip = y < 160 ? 0 : 1;
    const yy = y - chip * 160;
    const page = yy >> 3, bit = 0x80 >> (yy & 7);
    const idx = (chip * 20 + page) * 200 + x;
    this.lcdRam[idx] |= bit;
  }
  fontGlyphKanji(ba) {
    // mirror of the game's addressing (see gen_font.py)
    let adj = (ba - 0xFA40) & 0xFFFF, base;
    if (ba >= 0xFA40) base = 0x1C40;
    else {
      const adj2 = (adj - 0xE600) & 0xFFFF;
      if (adj >= 0xE600) { base = 0x1460; adj = adj2; }
      else {
        const adj3 = (adj2 - 0xA800) & 0xFFFF;
        if (adj2 >= 0xA800) { base = 0x0260; adj = adj3; }
        else { base = 0x0000; adj = (adj3 - 0xF900) & 0xFFFF; }
      }
    }
    const idx = base + ((adj >> 8) & 0xFF) * 0xC0 + (adj & 0xFF);
    const off = 0x180000 + idx * 32;
    return this.mem.subarray(off, off + 32);
  }
  fontGlyphAscii(code) {
    const off = 0x180000 + 0x3C000 + code * 16;
    return this.mem.subarray(off, off + 16);
  }

  // ---- input ----
  queueKey(kcd) {
    this.keyQueue.push(kcd);
    this.mem[0xF010] = 0; this.mem[0xF011] = 0; // KeyTimer reset
    this.blockedOnKey = false;
  }
  pollInKey() {
    if (this.keyQueue.length) return this.keyQueue.shift();
    return KCD.NONE;
  }
  peekInKey() {
    if (this.keyQueue.length) return this.keyQueue[0];
    // held key (auto-repeat style): return first held KCD
    for (const k of this.heldKcd) return k;
    return KCD.NONE;
  }

  // ---- CPU run slice ----
  // returns 'ok' | 'blocked-key' | 'waiting' | 'exited' | 'halted'
  run(cycleBudget) {
    const cpu = this.cpu;
    let used = 0;
    while (used < cycleBudget) {
      if (this.exited) return 'exited';
      if (cpu.halted) return 'halted';
      if (this.waitUntilMs > this.nowMs) return 'waiting';
      // API trap?
      if (cpu.pc >= API_TRAP_BASE && cpu.pc < API_TRAP_BASE + 55 * 2 && ((cpu.pc - API_TRAP_BASE) % 2 === 0)) {
        const n = (cpu.pc - API_TRAP_BASE) / 2;
        const r = this.apiCall(n);
        if (r === 'block') { this.blockedOnKey = true; return 'blocked-key'; }
        // Value-returning APIs leave flags reflecting A on the real BIOS
        // (the game tests Z right after InKeyWait to decide floor generation).
        if ([4, 6, 14, 15, 16, 17, 47, 49, 50, 51, 54].includes(n)) {
          cpu.sc = (cpu.sc & ~0x0F) | (cpu.a === 0 ? 0x01 : 0) | (cpu.a & 0x80 ? 0x08 : 0);
        }
        // emulate RET (maximum mode): pop PC, pop CB
        cpu.pc = cpu.pop16(); cpu.cb = cpu.pop8(); cpu.nb = cpu.cb;
        used += 8;
        continue;
      }
      if (cpu.pc === EXIT_TRAP) {
        // tail-jump to system (used by sound driver as return): emulate RET if stack looks sane, else exit
        cpu.pc = cpu.pop16(); cpu.cb = cpu.pop8(); cpu.nb = cpu.cb;
        used += 8;
        if (cpu.pc === EXIT_TRAP) { this.exited = true; return 'exited'; }
        continue;
      }
      const c = cpu.step();
      used += c;
      this.nowMs += c / 1000; // effective ~1 MHz, calibrated on hardware (Tab5 build)
      // 32Hz counter (Count32 at 0xF00F)
      this._c32acc = (this._c32acc || 0) + c;
      if (this._c32acc >= 31250) { this._c32acc -= 31250; this.mem[0xF00F] = (this.mem[0xF00F] + 1) & 0xFF; }
    }
    return 'ok';
  }

  apiRet() { /* handled in run() */ }

  apiCall(n) {
    const cpu = this.cpu;
    if (this.logApi) this.apiLog.push(n);
    switch (n) {
      case 1: this.exited = true; return; // PowerOff
      case 2: this.powerSaveDepth++; return;
      case 3: this.powerSaveDepth = Math.max(0, this.powerSaveDepth - 1); return;
      case 4: { const old = this.waitState; this.waitState = cpu.a; cpu.a = old; return; }
      case 5: return; // Refresh
      case 6: { const old = this.screenMode; this.screenMode = cpu.a; cpu.a = old; this.lcdDirty = true; return; }
      case 7: { // PutChar: BA=code, L=X, H=Y
        this.drawChar(cpu.ba, cpu.l, cpu.h); return;
      }
      case 8: { // PutChar2 at cursor
        const adv = this.drawChar(cpu.ba, this.curX, this.curY);
        this.curX += adv; return;
      }
      case 9: case 10: { // PutStr / PutStr2: XP,IX string; n=10 starts at cursor? both print from cursor pos per docs (PutStr2 = at current pos without locate?) 
        let pa = (cpu.xp << 16) | cpu.ix;
        let cx = this.curX, cy = this.curY;
        for (let i = 0; i < 512; i++) {
          const b1 = this.mem[pa++];
          if (b1 === 0x00 || b1 === 0xFF) break;
          if (b1 >= 0x81 && b1 <= 0xFC) {
            const b2 = this.mem[pa++];
            cx += this.drawChar((b1 << 8) | b2, cx, cy);
          } else {
            cx += this.drawChar(b1, cx, cy);
          }
        }
        if (n === 10) { this.curX = cx; }
        return;
      }
      case 11: case 12: { // PutNum / PutNum2: IX = value
        const s = String(cpu.ix);
        let cx = this.curX, cy = this.curY;
        for (const ch of s) cx += this.drawChar(ch.charCodeAt(0), cx, cy);
        if (n === 12) this.curX = cx;
        return;
      }
      case 13: return; // Indicator: ignore
      case 14: cpu.a = this.pollInKey(); return;
      case 15: { // InKeyWait
        if (!this.keyQueue.length) return 'block';
        cpu.a = this.keyQueue.shift();
        return;
      }
      case 16: cpu.a = this.peekInKey(); return;
      case 17: { // ReadKey
        let ksc = KSC.NONE;
        for (const k of this.heldKsc) { ksc = k; break; }
        cpu.a = ksc;
        // row bit patterns: rows by KSC//8 -> L (row0), B (row1), H (row2); bit = KSC%8
        let lo = 0, mid = 0, hi = 0;
        for (const k of this.heldKsc) {
          if (k === KSC.NONE) continue;
          const bit = 1 << (k % 8);
          if (k < 8) lo |= bit; else if (k < 16) mid |= bit; else hi |= bit;
        }
        cpu.l = lo; cpu.b = mid; cpu.h = hi;
        return;
      }
      case 18: case 19: cpu.a = KCD.OK; return; // Input: not used by the game
      case 20: case 21: cpu.a = 0x20; return;   // GetChar: blank
      case 22: this.lcdRam.fill(0); this.lcdDirty = true; return; // ClearScreen
      case 23: case 24: return; // CursorOn/Off
      case 25: this.curX = cpu.l; this.curY = cpu.h; return; // Locate
      case 26: cpu.l = this.curX; cpu.h = this.curY; return; // GetPos
      case 31: this.keyMode = cpu.a; return;
      case 32: this.keyMap = cpu.b; return;
      case 33: if (this.onBeep) this.onBeep('beep'); return;
      case 34: if (this.onBeep) this.onBeep('click'); return;
      case 35: { // Sound: A=note, B: 0=continue(next duration?) / 0xFF=stop
        if (cpu.a === 0xFF || cpu.b === 0xFF) { this.sndOn = false; if (this.onSound) this.onSound(0, false); }
        else if (cpu.a > 0) {
          const semis = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
          const note = cpu.a - 1;
          const f = Math.round(261.63 * Math.pow(2, (note % 48) / 12));
          this.sndOn = true; if (this.onSound) this.onSound(f, true);
        }
        return;
      }
      case 37: case 38: return; // DialTone/Dial
      case 44: { // GPset: HL swapped in via API_H: IX=x, IY=y in HL-form... use IX,IY as x,y after macro swap semantics: API_H moves HL->IX etc. At trap time, registers are post-macro: IX holds original HL? Approximate: plot (cpu.ix, cpu.iy)
        this.plotPx(cpu.ix, cpu.iy); this.lcdDirty = true; return;
      }
      case 45: cpu.a = 0; return; // GPoint
      case 46: return; // SetTime
      case 47: { const d = new Date(); cpu.b = d.getHours(); cpu.a = d.getMinutes(); cpu.l = d.getSeconds(); return; }
      case 48: return; // SetDate
      case 49: { const d = new Date(); cpu.ix = d.getFullYear(); cpu.b = d.getMonth() + 1; cpu.a = d.getDate(); return; }
      case 50: cpu.a = new Date().getDay(); return;
      case 51: { // Random: LCG on RandSeed
        let s = this.mem[0xF017];
        s = (s * 109 + 57) & 0xFF; // simple LCG
        this.mem[0xF017] = s;
        cpu.a = s; return;
      }
      case 52: { // Wait: A in 10ms units
        this.waitUntilMs = this.nowMs + cpu.a * 10;
        return;
      }
      case 53: this.waitTimerDeadline = this.nowMs + cpu.a * 10; return; // SetWaitTimer
      case 54: { // GetWaitTimer
        const rem = Math.max(0, Math.ceil((this.waitTimerDeadline - this.nowMs) / 10));
        cpu.a = Math.min(255, rem); return;
      }
      default:
        if (this.logApi) this.apiLog.push('UNIMPL ' + n);
        return;
    }
  }
}

if (typeof module !== 'undefined') module.exports = { VW200, KCD, KSC, API_NAMES };
