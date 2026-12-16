// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kyosuke Ishikawa
// S1C88 (E0C88) CPU core — Model 3, maximum mode (banked program memory).
// Decode table: OPTABLE from optable.js (generated from mindis2 instructions.json).
// Memory model:
//   fetch: logical<0x8000 -> physical=logical (common, page 0); else physical = CB*0x8000 + (logical-0x8000)
//   data : physical = (page<<16) | logical16   (page = EP/XP/YP per addressing mode)
//   stack: physical = SP (page 0)
// Branch rules (maximum mode): taken branch -> CB=NB; conditional not taken -> NB=CB.
// CALL pushes CB,PC(H),PC(L) (in that order from high addresses); RET pops PC then CB, NB=CB.
"use strict";

const FZ = 0x01, FC = 0x02, FV = 0x04, FN = 0x08, FD = 0x10, FU = 0x20, FI0 = 0x40, FI1 = 0x80;

class S1C88 {
  constructor(bus) {
    this.bus = bus; // {read(pa), write(pa,v)}
    this.reset();
  }
  reset() {
    this.a = 0; this.b = 0; this.h = 0; this.l = 0;
    this.ix = 0; this.iy = 0; this.sp = 0; this.pc = 0;
    this.br = 0; this.ep = 0; this.xp = 0; this.yp = 0;
    this.cb = 1; this.nb = 1; this.sc = 0;
    this.halted = false;
    this.cycles = 0;
  }
  get ba() { return ((this.b << 8) | this.a) & 0xFFFF; }
  set ba(v) { this.b = (v >> 8) & 0xFF; this.a = v & 0xFF; }
  get hl() { return ((this.h << 8) | this.l) & 0xFFFF; }
  set hl(v) { this.h = (v >> 8) & 0xFF; this.l = v & 0xFF; }

  // ---- memory helpers ----
  fetchPhys(logical) { return logical < 0x8000 ? logical : (this.cb << 15) + (logical - 0x8000); }
  rd(pa) { return this.bus.read(pa); }
  wr(pa, v) { this.bus.write(pa, v & 0xFF); }
  rd16(pa) { return this.rd(pa) | (this.rd(pa + 1) << 8); }
  wr16(pa, v) { this.wr(pa, v & 0xFF); this.wr(pa + 1, (v >> 8) & 0xFF); }
  fetchByte() { const v = this.rd(this.fetchPhys(this.pc)); this.pc = (this.pc + 1) & 0xFFFF; return v; }

  push8(v) { this.sp = (this.sp - 1) & 0xFFFF; this.wr(this.sp, v); }
  push16(v) { this.push8((v >> 8) & 0xFF); this.push8(v & 0xFF); }
  pop8() { const v = this.rd(this.sp); this.sp = (this.sp + 1) & 0xFFFF; return v; }
  pop16() { const lo = this.pop8(); const hi = this.pop8(); return (hi << 8) | lo; }

  // ---- flags ----
  setFlag(f, on) { if (on) this.sc |= f; else this.sc &= ~f; }
  setZN8(v) { this.setFlag(FZ, v === 0); this.setFlag(FN, (v & 0x80) !== 0); }
  setZN16(v) { this.setFlag(FZ, v === 0); this.setFlag(FN, (v & 0x8000) !== 0); }

  cond(c) {
    const z = (this.sc & FZ) !== 0, cy = (this.sc & FC) !== 0, v = (this.sc & FV) !== 0, n = (this.sc & FN) !== 0;
    switch (c) {
      case 'Z': return z; case 'NZ': return !z;
      case 'C': return cy; case 'NC': return !cy;
      case 'V': return v; case 'NV': return !v;
      case 'P': return !n; case 'M': return n;
      case 'LT': return n !== v; case 'LE': return z || (n !== v);
      case 'GT': return !z && (n === v); case 'GE': return n === v;
      case 'F0': return (this.sc & 0x01) !== 0 && false; // F0-F3 not in SC; handled below
      default: return true;
    }
  }

  // ---- operand access ----
  addrOf(op, vals) {
    switch (op) {
      case '[HL]': return (this.ep << 16) | this.hl;
      case '[IX]': return (this.xp << 16) | this.ix;
      case '[IY]': return (this.yp << 16) | this.iy;
      case '[IX+L]': return (this.xp << 16) | ((this.ix + this.l) & 0xFFFF);
      case '[IY+L]': return (this.yp << 16) | ((this.iy + this.l) & 0xFFFF);
      case '[IX+{2}h]': return (this.xp << 16) | ((this.ix + vals[2]) & 0xFFFF);
      case '[IY+{2}h]': return (this.yp << 16) | ((this.iy + vals[2]) & 0xFFFF);
      case '[BR:{0}h]': return (this.ep << 16) | ((this.br << 8) | vals[0]);
      case '[{1}h]': return (this.ep << 16) | vals[1];
      case '[SP+{0}h]': return (this.sp + vals[0]) & 0xFFFF;
      default: throw new Error('addrOf: ' + op);
    }
  }
  isMem(op) { return op.startsWith('['); }
  get8(op, vals) {
    switch (op) {
      case 'A': return this.a; case 'B': return this.b;
      case 'H': return this.h; case 'L': return this.l;
      case 'BR': return this.br; case 'EP': return this.ep;
      case 'XP': return this.xp; case 'YP': return this.yp;
      case 'NB': return this.nb; case 'SC': return this.sc;
      case '#{0}h': return vals[0]; case '#{4}h': return vals[4];
      default:
        if (this.isMem(op)) return this.rd(this.addrOf(op, vals));
        throw new Error('get8: ' + op);
    }
  }
  set8(op, vals, v) {
    v &= 0xFF;
    switch (op) {
      case 'A': this.a = v; return; case 'B': this.b = v; return;
      case 'H': this.h = v; return; case 'L': this.l = v; return;
      case 'BR': this.br = v; return; case 'EP': this.ep = v; return;
      case 'XP': this.xp = v; return; case 'YP': this.yp = v; return;
      case 'NB': this.nb = v; return; case 'SC': this.sc = v; return;
      default:
        if (this.isMem(op)) { this.wr(this.addrOf(op, vals), v); return; }
        throw new Error('set8: ' + op);
    }
  }
  get16(op, vals) {
    switch (op) {
      case 'BA': return this.ba; case 'HL': return this.hl;
      case 'IX': return this.ix; case 'IY': return this.iy;
      case 'SP': return this.sp; case 'PC': return this.pc;
      case '#{1}h': return vals[1];
      default:
        if (this.isMem(op)) return this.rd16(this.addrOf(op, vals));
        throw new Error('get16: ' + op);
    }
  }
  set16(op, vals, v) {
    v &= 0xFFFF;
    switch (op) {
      case 'BA': this.ba = v; return; case 'HL': this.hl = v; return;
      case 'IX': this.ix = v; return; case 'IY': this.iy = v; return;
      case 'SP': this.sp = v; return; case 'PC': this.pc = v; return;
      default:
        if (this.isMem(op)) { this.wr16(this.addrOf(op, vals), v); return; }
        throw new Error('set16: ' + op);
    }
  }
  static isReg16(op) { return ['BA', 'HL', 'IX', 'IY', 'SP', 'PC'].includes(op); }

  // ---- ALU ----
  alu8(kind, x, y) { // returns result, sets flags (CP: caller discards)
    let r;
    const cin = (this.sc & FC) ? 1 : 0;
    switch (kind) {
      case 'ADD': r = x + y; this.setFlag(FC, r > 0xFF); this.setFlag(FV, ((x ^ r) & (y ^ r) & 0x80) !== 0); break;
      case 'ADC': r = x + y + cin; this.setFlag(FC, r > 0xFF); this.setFlag(FV, ((x ^ r) & (y ^ r) & 0x80) !== 0); break;
      case 'SUB': case 'CP': r = x - y; this.setFlag(FC, r < 0); this.setFlag(FV, ((x ^ y) & (x ^ r) & 0x80) !== 0); break;
      case 'SBC': r = x - y - cin; this.setFlag(FC, r < 0); this.setFlag(FV, ((x ^ y) & (x ^ r) & 0x80) !== 0); break;
      case 'AND': r = x & y; this.setFlag(FC, false); this.setFlag(FV, false); break;
      case 'OR': r = x | y; this.setFlag(FC, false); this.setFlag(FV, false); break;
      case 'XOR': r = x ^ y; this.setFlag(FC, false); this.setFlag(FV, false); break;
      default: throw new Error('alu8 ' + kind);
    }
    r &= 0xFF;
    this.setZN8(r);
    return r;
  }
  alu16(kind, x, y) {
    let r;
    const cin = (this.sc & FC) ? 1 : 0;
    switch (kind) {
      case 'ADD': r = x + y; this.setFlag(FC, r > 0xFFFF); this.setFlag(FV, ((x ^ r) & (y ^ r) & 0x8000) !== 0); break;
      case 'ADC': r = x + y + cin; this.setFlag(FC, r > 0xFFFF); this.setFlag(FV, ((x ^ r) & (y ^ r) & 0x8000) !== 0); break;
      case 'SUB': case 'CP': r = x - y; this.setFlag(FC, r < 0); this.setFlag(FV, ((x ^ y) & (x ^ r) & 0x8000) !== 0); break;
      case 'SBC': r = x - y - cin; this.setFlag(FC, r < 0); this.setFlag(FV, ((x ^ y) & (x ^ r) & 0x8000) !== 0); break;
      default: throw new Error('alu16 ' + kind);
    }
    r &= 0xFFFF;
    this.setZN16(r);
    return r;
  }

  // ---- decode + execute one instruction ----
  step() {
    if (this.halted) return 1;
    const pc0 = this.pc;
    const b0 = this.fetchByte();
    let table = OPTABLE.main, op = b0, prefix = 0;
    if (b0 === 0xCE) { table = OPTABLE.ce; prefix = 1; op = this.fetchByte(); }
    else if (b0 === 0xCF) { table = OPTABLE.cf; prefix = 2; op = this.fetchByte(); }
    const entry = table[op];
    if (!entry) { this.halted = true; throw new Error(`Undefined opcode ${prefix ? (prefix === 1 ? 'CE' : 'CF') + ' ' : ''}${op.toString(16)} at L${pc0.toString(16)} CB=${this.cb.toString(16)}`); }
    const [fmt, len, fixed] = entry;
    // remaining bytes
    const bytes = [b0];
    if (prefix) bytes.push(op);
    while (bytes.length < len) bytes.push(this.fetchByte());
    // operand values by placeholder index, consumed in order of appearance in fmt
    const vals = {};
    const freeIdx = [];
    for (let i = 0; i < len; i++) if (fixed[i] === -1) freeIdx.push(i);
    let fi = 0;
    const phRe = /\{(\d)\}/g;
    let m;
    const phOrder = [];
    while ((m = phRe.exec(fmt)) !== null) phOrder.push(parseInt(m[1], 10));
    for (const ph of phOrder) {
      if (ph === 0 || ph === 4) { vals[ph] = bytes[freeIdx[fi++]]; }
      else if (ph === 1) { vals[ph] = bytes[freeIdx[fi]] | (bytes[freeIdx[fi + 1]] << 8); fi += 2; }
      else if (ph === 2) { let v = bytes[freeIdx[fi++]]; if (v >= 0x80) v -= 0x100; vals[ph] = v; }
      else if (ph === 3) { let v = bytes[freeIdx[fi]] | (bytes[freeIdx[fi + 1]] << 8); fi += 2; if (v >= 0x8000) v -= 0x10000; vals[ph] = v; }
    }
    this.exec(fmt, vals, pc0, len);
    this.cycles += 10; // calibrated with the Tab5 build (effective ~1 MHz)
    return 4;
  }

  branchTaken() { this.cb = this.nb; }
  branchNotTaken() { this.nb = this.cb; }

  exec(fmt, vals, pc0, len) {
    const spIdx = fmt.indexOf(' ');
    const head = spIdx < 0 ? fmt : fmt.slice(0, spIdx);
    const ops = spIdx < 0 ? [] : fmt.slice(spIdx + 1).split(',');
    const nextPc = (pc0 + len) & 0xFFFF;

    switch (head) {
      case 'NOP': return;
      case 'HALT': case 'SLP': this.halted = true; return;
      case 'LD': {
        const [d, s] = ops;
        if (S1C88.isReg16(d) || S1C88.isReg16(s)) this.set16(d, vals, this.get16(s, vals));
        else this.set8(d, vals, this.get8(s, vals));
        return;
      }
      case 'ADD': case 'ADC': case 'SUB': case 'SBC': case 'AND': case 'OR': case 'XOR': case 'CP': {
        const [d, s] = ops;
        if (S1C88.isReg16(d)) {
          const r = this.alu16(head, this.get16(d, vals), this.get16(s, vals));
          if (head !== 'CP') this.set16(d, vals, r);
        } else {
          const r = this.alu8(head, this.get8(d, vals), this.get8(s, vals));
          if (head !== 'CP') this.set8(d, vals, r);
        }
        return;
      }
      case 'INC': case 'DEC': {
        const d = ops[0], delta = head === 'INC' ? 1 : -1;
        if (S1C88.isReg16(d) || d === 'SP') {
          const r = (this.get16(d, vals) + delta) & 0xFFFF;
          this.set16(d, vals, r);
          this.setFlag(FZ, r === 0);
        } else {
          const x = this.get8(d, vals);
          const r = (x + delta) & 0xFF;
          this.set8(d, vals, r);
          this.setZN8(r);
          this.setFlag(FV, delta > 0 ? x === 0x7F : x === 0x80);
        }
        return;
      }
      case 'SLA': case 'SLL': case 'SRA': case 'SRL': case 'RL': case 'RLC': case 'RR': case 'RRC': {
        const d = ops[0];
        let v = this.get8(d, vals);
        const oldC = (this.sc & FC) ? 1 : 0;
        let newC;
        switch (head) {
          case 'SLA': case 'SLL': newC = (v >> 7) & 1; v = (v << 1) & 0xFF; break;
          case 'SRA': newC = v & 1; v = (v >> 1) | (v & 0x80); break;
          case 'SRL': newC = v & 1; v = v >> 1; break;
          case 'RL': newC = (v >> 7) & 1; v = ((v << 1) | oldC) & 0xFF; break;
          case 'RLC': newC = (v >> 7) & 1; v = ((v << 1) | newC) & 0xFF; break;
          case 'RR': newC = v & 1; v = (v >> 1) | (oldC << 7); break;
          case 'RRC': newC = v & 1; v = (v >> 1) | (newC << 7); break;
        }
        this.set8(d, vals, v);
        this.setFlag(FC, newC !== 0);
        this.setZN8(v);
        if (head === 'SLA') this.setFlag(FV, (((this.sc & FN) !== 0) !== (newC !== 0)));
        else this.setFlag(FV, false);
        return;
      }
      case 'CPL': {
        const d = ops[0];
        this.set8(d, vals, this.get8(d, vals) ^ 0xFF);
        this.setFlag(FN, true);
        return;
      }
      case 'NEG': {
        const d = ops[0];
        const x = this.get8(d, vals);
        const r = (-x) & 0xFF;
        this.set8(d, vals, r);
        this.setZN8(r);
        this.setFlag(FC, x !== 0);
        this.setFlag(FV, x === 0x80);
        return;
      }
      case 'BIT': {
        const [d, s] = ops;
        const r = this.get8(d, vals) & this.get8(s, vals);
        this.setFlag(FZ, r === 0);
        this.setFlag(FN, (r & 0x80) !== 0);
        return;
      }
      case 'EX': {
        const [d, s] = ops;
        if (S1C88.isReg16(d) || S1C88.isReg16(s)) {
          const x = this.get16(d, vals), y = this.get16(s, vals);
          this.set16(d, vals, y); this.set16(s, vals, x);
        } else {
          const x = this.get8(d, vals), y = this.get8(s, vals);
          this.set8(d, vals, y); this.set8(s, vals, x);
        }
        return;
      }
      case 'SWAP': {
        const d = ops[0];
        const v = this.get8(d, vals);
        this.set8(d, vals, ((v << 4) | (v >> 4)) & 0xFF);
        return;
      }
      case 'MLT': {
        const r = this.l * this.a;
        this.hl = r;
        this.setFlag(FZ, r === 0); this.setFlag(FN, (r & 0x8000) !== 0);
        this.setFlag(FV, false); this.setFlag(FC, false);
        return;
      }
      case 'DIV': {
        if (this.a === 0) { this.setFlag(FV, true); return; }
        const q = Math.floor(this.hl / this.a), rem = this.hl % this.a;
        if (q > 0xFF) { this.setFlag(FV, true); this.setZN8(this.l); return; }
        this.l = q; this.h = rem;
        this.setFlag(FV, false); this.setFlag(FC, false);
        this.setZN8(q);
        return;
      }
      case 'PACK': {
        this.a = ((this.b & 0x0F) << 4) | (this.a & 0x0F);
        return;
      }
      case 'UPCK': {
        const x = this.a;
        this.b = (x >> 4) & 0x0F; this.a = x & 0x0F;
        return;
      }
      case 'SEP': {
        this.b = (this.a & 0x80) ? 0xFF : 0x00;
        return;
      }
      case 'PUSH': {
        const d = ops[0];
        switch (d) {
          case 'BA': this.push16(this.ba); return;
          case 'HL': this.push16(this.hl); return;
          case 'IX': this.push16(this.ix); return;
          case 'IY': this.push16(this.iy); return;
          case 'BR': this.push8(this.br); return;
          case 'EP': this.push8(this.ep); return;
          case 'SC': this.push8(this.sc); return;
          case 'IP': this.push8(this.xp); this.push8(this.yp); return;
          case 'A': this.push8(this.a); return;
          case 'B': this.push8(this.b); return;
          case 'L': this.push8(this.l); return;
          case 'H': this.push8(this.h); return;
          case 'ALL':
            this.push16(this.ba); this.push16(this.hl); this.push16(this.ix); this.push16(this.iy); this.push8(this.br);
            return;
          case 'ALE':
            this.push16(this.ba); this.push16(this.hl); this.push16(this.ix); this.push16(this.iy);
            this.push8(this.br); this.push8(this.ep); this.push8(this.xp); this.push8(this.yp);
            return;
          default: throw new Error('PUSH ' + d);
        }
      }
      case 'POP': {
        const d = ops[0];
        switch (d) {
          case 'BA': this.ba = this.pop16(); return;
          case 'HL': this.hl = this.pop16(); return;
          case 'IX': this.ix = this.pop16(); return;
          case 'IY': this.iy = this.pop16(); return;
          case 'BR': this.br = this.pop8(); return;
          case 'EP': this.ep = this.pop8(); return;
          case 'SC': this.sc = this.pop8(); return;
          case 'IP': this.yp = this.pop8(); this.xp = this.pop8(); return;
          case 'A': this.a = this.pop8(); return;
          case 'B': this.b = this.pop8(); return;
          case 'L': this.l = this.pop8(); return;
          case 'H': this.h = this.pop8(); return;
          case 'ALL':
            this.br = this.pop8(); this.iy = this.pop16(); this.ix = this.pop16(); this.hl = this.pop16(); this.ba = this.pop16();
            return;
          case 'ALE':
            this.yp = this.pop8(); this.xp = this.pop8(); this.ep = this.pop8(); this.br = this.pop8();
            this.iy = this.pop16(); this.ix = this.pop16(); this.hl = this.pop16(); this.ba = this.pop16();
            return;
          default: throw new Error('POP ' + d);
        }
      }
      case 'CALL': { // CALL [{1}h]
        const target = this.rd16(this.addrOf(ops[0], vals));
        this.push8(this.cb); this.push16(nextPc);
        this.pc = target;
        this.branchTaken();
        return;
      }
      case 'CARS': case 'CARL': {
        let condOk = true, rel;
        if (ops.length === 2) { condOk = this.cond(ops[0]); rel = vals[2] !== undefined ? vals[2] : vals[3]; }
        else rel = vals[2] !== undefined ? vals[2] : vals[3];
        if (condOk) {
          this.push8(this.cb); this.push16(nextPc);
          this.pc = (nextPc - 1 + rel) & 0xFFFF;
          this.branchTaken();
        } else this.branchNotTaken();
        return;
      }
      case 'RET': {
        this.pc = this.pop16();
        this.cb = this.pop8(); this.nb = this.cb;
        return;
      }
      case 'RETS': {
        this.pc = (this.pop16() + 2) & 0xFFFF;
        this.cb = this.pop8(); this.nb = this.cb;
        return;
      }
      case 'RETE': {
        this.sc = this.pop8();
        this.pc = this.pop16();
        this.cb = this.pop8(); this.nb = this.cb;
        return;
      }
      case 'INT': { // INT [{0}h] vector at page 0
        const vecAddr = vals[0];
        const target = this.rd16(vecAddr);
        this.push8(this.cb); this.push16(nextPc); this.push8(this.sc);
        this.pc = target;
        this.branchTaken();
        return;
      }
      case 'JP': {
        if (ops[0] === 'HL') { this.pc = this.hl; this.branchTaken(); return; }
        // JP [{0}h]
        const target = this.rd16(vals[0]);
        this.pc = target;
        this.branchTaken();
        return;
      }
      case 'JRS': case 'JRL': {
        let condOk = true, rel;
        if (ops.length === 2) { condOk = this.cond(ops[0]); rel = vals[2] !== undefined ? vals[2] : vals[3]; }
        else rel = vals[2] !== undefined ? vals[2] : vals[3];
        if (condOk) { this.pc = (nextPc - 1 + rel) & 0xFFFF; this.branchTaken(); }
        else this.branchNotTaken();
        return;
      }
      case 'DJR': { // DJR NZ,{2}
        this.b = (this.b - 1) & 0xFF;
        if (this.b !== 0) { this.pc = (nextPc - 1 + vals[2]) & 0xFFFF; this.branchTaken(); }
        else this.branchNotTaken();
        return;
      }
      default:
        throw new Error('Unimplemented mnemonic: ' + fmt);
    }
  }
}

if (typeof module !== 'undefined') module.exports = { S1C88 };
