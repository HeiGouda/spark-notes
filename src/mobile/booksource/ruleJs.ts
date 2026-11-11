/**
 * 书源规则里很小的一截表达式。
 *
 * 只做变量、字符串加工和同一次解析里的 java.put/get。
 * 不跑任意脚本：没有 eval / Function，也不发网络、不读文件、不起进程。
 */

export class RuleJsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuleJsError";
  }
}

export interface JsEnv {
  result: string;
  baseUrl: string;
  key: string;
  page: string;
  book: Record<string, string>;
  chapter: Record<string, string>;
  source: Record<string, string>;
  vars: Map<string, string>;
  /** java.getString：用一条普通规则去读当前 result */
  readRule?: (rule: string) => string;
}

const STRING_METHODS = new Set([
  "replace",
  "replaceAll",
  "match",
  "split",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
  "substring",
  "substr",
  "slice",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "charAt",
  "concat",
  "search",
]);

const BLOCKED = new Set([
  "constructor",
  "__proto__",
  "prototype",
  "caller",
  "callee",
  "__defineGetter__",
  "__defineSetter__",
]);

export function runRuleJs(code: string, env: JsEnv): unknown {
  const src = code.replace(/^\uFEFF/, "").trim();
  if (!src) return env.result;
  if (src.length > 20000) throw new RuleJsError("这条规则太长，当前版本还不支持");
  const parser = new Parser(src, env);
  let last: unknown = "";
  let guard = 0;
  while (!parser.eof()) {
    if (++guard > 300) throw new RuleJsError("这条规则太长，当前版本还不支持");
    parser.skipBreak();
    if (parser.eof()) break;
    last = parser.statement();
    parser.skipBreak(true);
  }
  return last;
}

class Parser {
  private i = 0;
  private readonly locals = new Map<string, unknown>();
  private steps = 0;

  constructor(
    private readonly src: string,
    private readonly env: JsEnv,
  ) {}

  eof(): boolean {
    this.skipSpace();
    return this.i >= this.src.length;
  }

  statement(): unknown {
    this.skipSpace();
    const kw = this.peekIdent();
    if (kw === "return") {
      this.i += 6;
      this.skipSpace();
      if (this.eofAt()) return "";
      return this.expression();
    }
    if (kw === "var" || kw === "let" || kw === "const") {
      this.i += kw.length;
      this.skipSpace();
      const name = this.ident();
      this.skipSpace();
      if (this.src[this.i] !== "=" || this.src[this.i + 1] === "=") throw new RuleJsError("这条规则里的变量写法当前版本还不支持");
      this.i += 1;
      const value = this.assign();
      this.locals.set(name, value);
      return value;
    }
    if (kw === "if" || kw === "for" || kw === "while" || kw === "function" || kw === "try" || kw === "catch") {
      throw new RuleJsError("这条规则里的 if/for/函数当前版本还不支持");
    }
    return this.expression();
  }

  private eofAt(): boolean {
    this.skipSpace();
    return this.i >= this.src.length || this.src[this.i] === ";";
  }

  private looksAssign(name: string): boolean {
    let j = this.i + name.length;
    while (j < this.src.length && /\s/.test(this.src[j])) j += 1;
    return this.src[j] === "=" && this.src[j + 1] !== "=";
  }

  private expression(): unknown {
    return this.comma();
  }

  private comma(): unknown {
    let left = this.assign();
    while (this.eat(",")) left = this.assign();
    return left;
  }

  private assign(): unknown {
    const mark = this.i;
    const name = this.peekIdent();
    if (name && name !== "true" && name !== "false" && name !== "null" && name !== "undefined" && this.looksAssign(name)) {
      this.i += name.length;
      this.skipSpace();
      this.i += 1;
      const value = this.assign();
      this.locals.set(name, value);
      return value;
    }
    this.i = mark;
    return this.ternary();
  }

  private ternary(): unknown {
    const cond = this.or();
    if (!this.eat("?")) return cond;
    const yes = this.assign();
    if (!this.eat(":")) throw new RuleJsError("这条规则里的三元表达式没写全");
    const no = this.ternary();
    return truthy(cond) ? yes : no;
  }

  private or(): unknown {
    let left = this.and();
    while (this.eat("||")) {
      const right = this.and();
      left = truthy(left) ? left : right;
    }
    return left;
  }

  private and(): unknown {
    let left = this.eq();
    while (this.eat("&&")) {
      const right = this.eq();
      left = truthy(left) ? right : left;
    }
    return left;
  }

  private eq(): unknown {
    let left = this.rel();
    for (;;) {
      if (this.eat("===")) left = left === this.rel();
      else if (this.eat("!==")) left = left !== this.rel();
      else if (this.eat("==")) left = looseEq(left, this.rel());
      else if (this.eat("!=")) left = !looseEq(left, this.rel());
      else break;
    }
    return left;
  }

  private rel(): unknown {
    let left = this.add();
    for (;;) {
      if (this.eat("<=")) left = Number(left) <= Number(this.add());
      else if (this.eat(">=")) left = Number(left) >= Number(this.add());
      else if (this.eat("<")) left = Number(left) < Number(this.add());
      else if (this.eat(">")) left = Number(left) > Number(this.add());
      else break;
    }
    return left;
  }

  private add(): unknown {
    let left = this.mul();
    for (;;) {
      if (this.eat("+")) left = concatOrAdd(left, this.mul());
      else if (this.eat("-")) left = Number(left) - Number(this.mul());
      else break;
    }
    return left;
  }

  private mul(): unknown {
    let left = this.unary();
    for (;;) {
      if (this.eat("*")) left = Number(left) * Number(this.unary());
      else if (this.eat("/")) left = Number(left) / Number(this.unary());
      else break;
    }
    return left;
  }

  private unary(): unknown {
    if (this.eat("!")) return !truthy(this.unary());
    if (this.eat("-")) return -Number(this.unary());
    if (this.eat("+")) return Number(this.unary());
    return this.postfix();
  }

  private postfix(): unknown {
    let value = this.primary();
    for (;;) {
      if (this.eat(".")) {
        const name = this.ident();
        if (this.eat("(")) {
          const args = this.args();
          value = callOn(value, name, args, this.env);
        } else {
          value = member(value, name);
        }
      } else if (this.eat("[")) {
        const key = this.expression();
        if (!this.eat("]")) throw new RuleJsError("这条规则里的下标没写全");
        value = index(value, key);
      } else if (this.eat("(")) {
        const args = this.args();
        value = callFn(value, args, this.env);
      } else break;
    }
    return value;
  }

  private primary(): unknown {
    this.skipSpace();
    this.tick();
    const ch = this.src[this.i];
    if (ch === "'" || ch === '"') return this.string();
    if (ch === "`") throw new RuleJsError("这条规则里的模板字符串当前版本还不支持");
    if (ch === "{") throw new RuleJsError("这条规则里的对象或语句当前版本还不支持");
    if (ch === "[") return this.array();
    if (ch === "(") {
      this.i += 1;
      const value = this.expression();
      if (!this.eat(")")) throw new RuleJsError("这条规则里的括号没写全");
      return value;
    }
    if (ch === "/") return this.regexp();
    if (ch >= "0" && ch <= "9") return this.number();
    const name = this.peekIdent();
    if (!name) throw new RuleJsError("这条规则里有一段表达式读不懂");
    this.i += name.length;
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "null") return null;
    if (name === "undefined") return undefined;
    return this.binding(name);
  }

  private array(): unknown[] {
    this.i += 1;
    const out: unknown[] = [];
    this.skipSpace();
    if (this.eat("]")) return out;
    for (;;) {
      out.push(this.assign());
      if (this.eat("]")) return out;
      if (!this.eat(",")) throw new RuleJsError("这条规则里的数组没写全");
      this.skipSpace();
      if (this.eat("]")) return out;
    }
  }

  private args(): unknown[] {
    const out: unknown[] = [];
    this.skipSpace();
    if (this.eat(")")) return out;
    for (;;) {
      out.push(this.assign());
      if (this.eat(")")) return out;
      if (!this.eat(",")) throw new RuleJsError("这条规则里的函数参数没写全");
    }
  }

  private binding(name: string): unknown {
    if (this.locals.has(name)) return this.locals.get(name);
    if (name === "result") return this.env.result;
    if (name === "baseUrl") return this.env.baseUrl;
    if (name === "key" || name === "searchKey") return this.env.key;
    if (name === "page" || name === "searchPage") return this.env.page;
    if (name === "book") return this.env.book;
    if (name === "chapter") return this.env.chapter;
    if (name === "source") return this.env.source;
    if (name === "String" || name === "JSON" || name === "java") return name;
    throw new RuleJsError(`这条规则里的 ${name} 当前版本还不支持`);
  }

  private string(): string {
    const q = this.src[this.i];
    this.i += 1;
    let out = "";
    while (this.i < this.src.length) {
      const ch = this.src[this.i];
      if (ch === q) {
        this.i += 1;
        return out;
      }
      if (ch === "\\") {
        const n = this.src[this.i + 1];
        if (n === "n") out += "\n";
        else if (n === "r") out += "\r";
        else if (n === "t") out += "\t";
        else if (n === "\\") out += "\\";
        else if (n === "'") out += "'";
        else if (n === '"') out += '"';
        else out += n ?? "";
        this.i += 2;
        continue;
      }
      out += ch;
      this.i += 1;
    }
    throw new RuleJsError("这条规则里的字符串没写全");
  }

  private number(): number {
    const m = /^[0-9]+(?:\.[0-9]+)?/.exec(this.src.slice(this.i));
    if (!m) throw new RuleJsError("这条规则里的数字读不懂");
    this.i += m[0].length;
    return Number(m[0]);
  }

  private regexp(): RegExp {
    this.i += 1;
    let body = "";
    while (this.i < this.src.length) {
      const ch = this.src[this.i];
      if (ch === "\\") {
        body += ch + (this.src[this.i + 1] ?? "");
        this.i += 2;
        continue;
      }
      if (ch === "/") {
        this.i += 1;
        let flags = "";
        while (this.i < this.src.length && /[gimsuy]/.test(this.src[this.i])) {
          flags += this.src[this.i];
          this.i += 1;
        }
        try {
          return new RegExp(body, flags);
        } catch {
          throw new RuleJsError("这条规则里的正则写错了");
        }
      }
      if (ch === "\n") break;
      body += ch;
      this.i += 1;
    }
    throw new RuleJsError("这条规则里的正则没写全");
  }

  private ident(): string {
    this.skipSpace();
    const name = this.peekIdent();
    if (!name) throw new RuleJsError("这条规则里少了个名字");
    this.i += name.length;
    return name;
  }

  private peekIdent(): string {
    this.skipSpace();
    const m = /^[A-Za-z_$][\w$]*/.exec(this.src.slice(this.i));
    return m?.[0] ?? "";
  }

  private eat(token: string): boolean {
    this.skipSpace();
    if (!this.src.startsWith(token, this.i)) return false;
    const next = this.src[this.i + token.length];
    if (token === "?" || token === ":") {
      /* 单独的符号 */
    } else if (/^[<>=!&|?]$/.test(token[0] ?? "") && next === token[0]) {
      return false;
    }
    this.i += token.length;
    return true;
  }

  skipBreak(semiOnly = false): void {
    for (;;) {
      this.skipSpace();
      if (this.src[this.i] === ";") {
        this.i += 1;
        continue;
      }
      if (!semiOnly && (this.src[this.i] === "\n" || this.src[this.i] === "\r")) {
        this.i += 1;
        continue;
      }
      break;
    }
  }

  private skipSpace(): void {
    while (this.i < this.src.length) {
      const ch = this.src[this.i];
      if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v") {
        this.i += 1;
        continue;
      }
      if (ch === "/" && this.src[this.i + 1] === "/") {
        this.i += 2;
        while (this.i < this.src.length && this.src[this.i] !== "\n") this.i += 1;
        continue;
      }
      if (ch === "/" && this.src[this.i + 1] === "*") {
        const end = this.src.indexOf("*/", this.i + 2);
        this.i = end < 0 ? this.src.length : end + 2;
        continue;
      }
      break;
    }
  }

  private tick(): void {
    this.steps += 1;
    if (this.steps > 4000) throw new RuleJsError("这条规则太长，当前版本还不支持");
  }
}

function truthy(value: unknown): boolean {
  return !(value === false || value === null || value === undefined || value === "" || value === 0 || Number.isNaN(value));
}

function looseEq(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return String(a) === String(b);
}

function concatOrAdd(left: unknown, right: unknown): unknown {
  if (typeof left === "string" || typeof right === "string") return String(left ?? "") + String(right ?? "");
  return Number(left) + Number(right);
}

function member(value: unknown, name: string): unknown {
  if (BLOCKED.has(name)) throw new RuleJsError("这条规则里的写法当前版本还不支持");
  if (value == null) throw new RuleJsError("没有取到匹配结果");
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    if (name === "length") return String(value).length;
    return { recv: String(value), name };
  }
  if (Array.isArray(value)) {
    if (name === "length") return value.length;
    return { recv: value, name };
  }
  if (typeof value === "object") {
    if (value && "recv" in value && "name" in value) throw new RuleJsError("这条规则里的写法当前版本还不支持");
    const rec = value as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(rec, name)) return "";
    return rec[name];
  }
  throw new RuleJsError(`这条规则里的 .${name} 当前版本还不支持`);
}

function index(value: unknown, key: unknown): unknown {
  if (value == null) throw new RuleJsError("没有取到匹配结果");
  if (typeof value === "string") return value[Number(key)] ?? "";
  if (Array.isArray(value)) {
    const at = Number(key);
    return Number.isInteger(at) ? value[at] : "";
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const prop = String(key);
    if (BLOCKED.has(prop)) throw new RuleJsError("这条规则里的写法当前版本还不支持");
    if (!Object.prototype.hasOwnProperty.call(rec, prop)) return "";
    return rec[prop];
  }
  throw new RuleJsError("这条规则里的下标当前版本还不支持");
}

function asCall(fn: unknown): { recv: unknown; name: string } | null {
  if (!fn || typeof fn !== "object" || !("recv" in fn) || !("name" in fn)) return null;
  const name = (fn as { name?: unknown }).name;
  if (typeof name !== "string") return null;
  return { recv: (fn as { recv: unknown }).recv, name };
}

function callFn(fn: unknown, args: unknown[], env: JsEnv): unknown {
  if (fn === "String") return args[0] == null ? "" : String(args[0]);
  if (fn === "JSON") throw new RuleJsError("这条规则里的 JSON 用法当前版本还不支持");
  const call = asCall(fn);
  if (call?.recv === "JSON") return callJson(call.name, args);
  if (call?.recv === "java") return callJava(call.name, args, env);
  if (call) return callOn(call.recv, call.name, args, env);
  throw new RuleJsError("这条规则里的函数当前版本还不支持");
}

function callJson(method: string, args: unknown[]): unknown {
  if (method === "parse") {
    if (args.length !== 1 || typeof args[0] !== "string") throw new RuleJsError("JSON.parse 只接受一段文本");
    try {
      return JSON.parse(args[0]) as unknown;
    } catch {
      throw new RuleJsError("JSON.parse 没能读懂这段文本");
    }
  }
  if (method === "stringify") {
    if (args.length !== 1) throw new RuleJsError("JSON.stringify 只接受一个值");
    try {
      return JSON.stringify(args[0]);
    } catch {
      throw new RuleJsError("JSON.stringify 没能写成文本");
    }
  }
  throw new RuleJsError(`这条规则里的 JSON.${method} 当前版本还不支持`);
}

function callJava(method: string, args: unknown[], env: JsEnv): unknown {
  if (method === "log" || method === "toast") return args[0] ?? "";
  if (method === "base64Decode" || method === "base64Decoder") return decode64(args[0]);
  if (method === "put") {
    const key = String(args[0] ?? "");
    if (looksRemote(key)) throw new RuleJsError("这条规则要访问网络（java.put），当前版本还不支持");
    const value = args.length > 1 && args[1] != null ? String(args[1]) : "";
    env.vars.set(key, value);
    return value;
  }
  if (method === "get") {
    if (args.length >= 2) throw new RuleJsError("这条规则要访问网络（java.get），当前版本还不支持");
    const key = String(args[0] ?? "");
    if (looksRemote(key)) throw new RuleJsError("这条规则要访问网络（java.get），当前版本还不支持");
    return env.vars.get(key) ?? "";
  }
  if (method === "getString") {
    if (!env.readRule) throw new RuleJsError("这条规则里的 java.getString 当前版本还不支持");
    return env.readRule(String(args[0] ?? ""));
  }
  if (method === "ajax" || method === "post" || method === "webView" || method === "startBrowser" || method === "getVerificationCode") {
    throw new RuleJsError(`这条规则要访问网络或本地能力（java.${method}），当前版本还不支持`);
  }
  throw new RuleJsError(`这条规则里的 java.${method} 当前版本还不支持`);
}

function callOn(recv: unknown, name: string, args: unknown[], env: JsEnv): unknown {
  if (recv === "java") return callJava(name, args, env);
  if (recv === "JSON") return callJson(name, args);
  if (recv === "String") return args[0] == null ? "" : String(args[0]);
  if (BLOCKED.has(name)) throw new RuleJsError("这条规则里的写法当前版本还不支持");
  if (typeof recv === "string" || typeof recv === "number" || typeof recv === "boolean") {
    if (!STRING_METHODS.has(name)) throw new RuleJsError(`这条规则里的 .${name} 当前版本还不支持`);
    const text = String(recv);
    const fn = (text as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
    if (typeof fn !== "function") throw new RuleJsError(`这条规则里的 .${name} 当前版本还不支持`);
    return fn.apply(text, args.map(plainArg));
  }
  if (Array.isArray(recv) && (name === "join" || name === "slice" || name === "indexOf")) {
    const fn = (recv as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
    return fn.apply(recv, args.map(plainArg));
  }
  throw new RuleJsError(`这条规则里的 .${name} 当前版本还不支持`);
}

function plainArg(value: unknown): unknown {
  if (value == null || typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof RegExp) return value;
  throw new RuleJsError("这条规则里的函数参数当前版本还不支持");
}

function looksRemote(value: string): boolean {
  return /^https?:/i.test(value.trim()) || /^\/\//.test(value.trim());
}

function decode64(value: unknown): string {
  const raw = String(value ?? "").trim();
  try {
    const bin = atob(raw);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    throw new RuleJsError("这段 base64 解不出来");
  }
}
