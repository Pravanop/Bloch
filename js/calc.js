// A tiny, safe expression evaluator for number fields: "2*0.35", "1/3", "-(a/2)+0.1", "sqrt(2)/2", "sin(30*pi/180)".
// No eval. Returns NaN for anything it does not understand.

const FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan, exp: Math.exp, ln: Math.log, log: Math.log10,
  deg: x => (x * 180) / Math.PI, rad: x => (x * Math.PI) / 180,
};
const CONSTS = { pi: Math.PI, e: Math.E };

function tokenize(src) {
  const s = src.replace(/[×·]/g, '*').replace(/[÷]/g, '/').replace(/[−–]/g, '-').replace(/\*\*/g, '^');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i));
      if (!m) return null;
      out.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length;
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z_0-9]*/.exec(s.slice(i));
      out.push({ t: 'id', v: m[0].toLowerCase() }); i += m[0].length;
    } else if ('+-*/^(),'.includes(ch)) { out.push({ t: ch }); i++; }
    else return null;
  }
  return out;
}

/** vars: optional { a: 5.1, ... } (lower-case names). */
export function evalExpr(src, vars = {}) {
  const text = String(src ?? '').trim();
  if (text === '') return NaN;
  const toks = tokenize(text.replace(/,(?=\d)/g, '.'));      // allow a decimal comma
  if (!toks || !toks.length) return NaN;
  let p = 0;
  const peek = () => toks[p], next = () => toks[p++];
  const fail = () => { throw new Error('bad'); };

  function expr() {
    let v = term();
    while (peek() && (peek().t === '+' || peek().t === '-')) { const op = next().t; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  function term() {
    let v = unary();
    while (peek() && (peek().t === '*' || peek().t === '/')) { const op = next().t; const r = unary(); v = op === '*' ? v * r : v / r; }
    // implicit multiplication: "2(3+1)", "2pi", "3a"
    while (peek() && (peek().t === '(' || peek().t === 'id' || peek().t === 'num')) {
      if (peek().t === 'num') fail();
      v *= unary();
    }
    return v;
  }
  function unary() {
    if (peek() && peek().t === '-') { next(); return -unary(); }
    if (peek() && peek().t === '+') { next(); return unary(); }
    return power();
  }
  function power() {
    const base = primary();
    if (peek() && peek().t === '^') { next(); return Math.pow(base, unary()); }
    return base;
  }
  function primary() {
    const tk = next();
    if (!tk) fail();
    if (tk.t === 'num') return tk.v;
    if (tk.t === '(') { const v = expr(); if (!next() || toks[p - 1].t !== ')') fail(); return v; }
    if (tk.t === 'id') {
      if (peek() && peek().t === '(') {
        const f = FUNCS[tk.v]; if (!f) fail();
        next(); const v = expr();
        if (!next() || toks[p - 1].t !== ')') fail();
        return f(v);
      }
      if (tk.v in vars) return vars[tk.v];
      if (tk.v in CONSTS) return CONSTS[tk.v];
      fail();
    }
    return fail();
  }

  try {
    const v = expr();
    if (p !== toks.length) return NaN;
    return Number.isFinite(v) ? v : NaN;
  } catch { return NaN; }
}

/** Is this text more than a plain number (i.e. worth showing the result)? */
export const isExpression = text => !/^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(String(text));

/** Shortest readable form of a computed value. */
export function formatValue(v) {
  if (!Number.isFinite(v)) return '';
  return String(parseFloat(v.toPrecision(10)));
}
