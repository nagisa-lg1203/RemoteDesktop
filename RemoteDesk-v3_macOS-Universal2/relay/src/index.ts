import { DurableObject } from "cloudflare:workers";
export interface Env { ROOM: DurableObjectNamespace }
const nameOk = (name: string) => /^[a-z0-9-]{3,24}$/.test(name) && !new Set(['api', 'agent', 'pc', 'admin', 'login']).has(name);
async function sha256hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url); const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/') return new Response(PORTAL, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; connect-src 'self' wss:; style-src 'unsafe-inline'" } });
    if (url.pathname === '/pass' || url.pathname === '/pass.html') return new Response(PASS_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" } });
    if ((parts[0] === 'agent' || parts[0] === 'pc') && nameOk(parts[1] || '')) {
      if (parts[0] === 'pc' && url.pathname === '/pc/' + parts[1] && request.headers.get('Upgrade') !== 'websocket') return Response.redirect(url.origin + '/pc/' + parts[1] + '/', 308);
      return env.ROOM.getByName(parts[1]).fetch(request);
    }
    return new Response('Not found', { status: 404 });
  }
};
type Meta = { role: string; authenticated: boolean; sid?: string };
export class RemoteDeskRoom extends DurableObject {
  pending = new Map<string, { resolve: (v: any) => void, reject: (e: any) => void, timer: ReturnType<typeof setTimeout> }>();
  constructor(ctx: DurableObjectState, env: Env) { super(ctx, env); }
  agentSocket(): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const m = ws.deserializeAttachment() as Meta;
      if (m.role === 'agent' && m.authenticated) return ws;
    }
    return null;
  }
  browserSocket(sid: string): WebSocket | null {
    for (const ws of this.ctx.getWebSockets()) {
      const m = ws.deserializeAttachment() as Meta;
      if (m.role === 'browser' && m.sid === sid) return ws;
    }
    return null;
  }
  b64ToBuffer(b64: string): ArrayBuffer {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }
  async fetch(request: Request) {
    const url = new URL(request.url);
    const kind = url.pathname.split('/')[1];
    if (request.headers.get('Upgrade') === 'websocket') {
      const role = kind === 'agent' ? 'agent' : 'browser';
      if (role === 'browser') {
        const agent = this.agentSocket();
        if (!agent) return new Response('PC is offline', { status: 503 });
        const pair = new WebSocketPair(); const [client, server] = Object.values(pair);
        const sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
        this.ctx.acceptWebSocket(server); server.serializeAttachment({ role, authenticated: false, sid });
        const path = url.pathname.replace(/^\/pc\/[^/]+/, '') || '/';
        agent.send(JSON.stringify({ t: 'ws-open', id: sid, p: path, cookie: request.headers.get('cookie') || '' }));
        return new Response(null, { status: 101, webSocket: client });
      }
      const pair = new WebSocketPair(); const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server); server.serializeAttachment({ role, authenticated: false });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (kind === 'agent') return new Response('WebSocket required', { status: 426 });
    const agent = this.agentSocket();
    if (!agent) return new Response('PC is offline', { status: 503 });
    const path = (url.pathname.replace(/^\/pc\/[^/]+/, '') || '/') + url.search;
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
    const result = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout')); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
    });
    agent.send(JSON.stringify({ t: 'req', id, m: request.method, p: path, b: body, ct: request.headers.get('content-type') || '', cookie: request.headers.get('cookie') || '' }));
    try {
      const res = await result;
      const headers = new Headers();
      if (res.ct) headers.set('content-type', res.ct);
      if (res.sc) headers.set('set-cookie', res.sc);
      return new Response(res.b ?? '', { status: res.s || 502, headers });
    } catch { return new Response('Relay timeout', { status: 504 }); }
  }
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const meta = ws.deserializeAttachment() as Meta;
    if (meta.role === 'agent' && !meta.authenticated) {
      if (typeof message !== 'string') return ws.close(4003, 'authentication required');
      const hello = JSON.parse(message); const stored = await this.ctx.storage.get<string>('secret');
      if (!hello.secret) return ws.close(4003, 'invalid host secret');
      const hash = await sha256hex(hello.secret);
      if (!stored) await this.ctx.storage.put('secret', hash);
      else if (stored === hash) { }
      else if (stored === hello.secret) await this.ctx.storage.put('secret', hash);
      else return ws.close(4003, 'invalid host secret');
      ws.serializeAttachment({ role: 'agent', authenticated: true }); return ws.send(JSON.stringify({ type: 'ready' }));
    }
    if (typeof message !== 'string') return;
    let frame: any;
    try { frame = JSON.parse(message); } catch { return; }
    if (meta.role === 'agent') {
      if (frame.t === 'res' && this.pending.has(frame.id)) {
        const p = this.pending.get(frame.id)!;
        this.pending.delete(frame.id); clearTimeout(p.timer); p.resolve(frame);
        return;
      }
      if (frame.t === 'ws' || frame.t === 'wsb') {
        const target = this.browserSocket(frame.id);
        if (target) target.send(frame.t === 'ws' ? frame.d : this.b64ToBuffer(frame.d));
        return;
      }
      if (frame.t === 'ws-close') {
        const target = this.browserSocket(frame.id);
        if (target) target.close(1000, 'pc closed');
        return;
      }
      return;
    }
    const agent = this.agentSocket();
    if (agent && meta.sid) agent.send(JSON.stringify({ t: 'ws', id: meta.sid, d: message }));
  }
  webSocketClose(ws: WebSocket, code: number, reason: string) {
    const meta = ws.deserializeAttachment() as Meta | null;
    if (meta && meta.role === 'browser' && meta.sid) {
      const agent = this.agentSocket();
      if (agent) agent.send(JSON.stringify({ t: 'ws-close', id: meta.sid }));
    }
    if (meta && meta.role === 'agent' && meta.authenticated) {
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('agent disconnected')); }
      this.pending.clear();
      for (const peer of this.ctx.getWebSockets()) {
        const m = peer.deserializeAttachment() as Meta;
        if (m.role === 'browser') peer.close(1011, 'agent disconnected');
      }
    }
    ws.close(code, reason);
  }
}
const PORTAL = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>RemoteDesk</title><main><h1>RemoteDesk</h1><form id=f><label>PC 名 <input id=n pattern="[a-z0-9-]{3,24}" required autofocus></label><button>接続</button></form><p id=s></p></main><script>const f=document.querySelector('#f'),n=document.querySelector('#n'),s=document.querySelector('#s');n.value=localStorage.rdName||'';f.onsubmit=e=>{e.preventDefault();if(!/^[a-z0-9-]{3,24}$/.test(n.value))return s.textContent='3〜24文字の英小文字・数字・ハイフンで入力してください';localStorage.rdName=n.value;location.href='/pc/'+encodeURIComponent(n.value)}</script>`;
const PASS_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>LUNAGS Pass</title>
</head>
<body>
<h1>LUNAGS Pass</h1>
<p>文章を合言葉で暗号化して長い文字列に変換します。同じ合言葉がないと元に戻せません。処理はすべてブラウザ内で行い、サーバーには送信しません。</p>

<h2>暗号化する</h2>
<p>
<label for="plain">元の文章</label><br>
<textarea id="plain" rows="6" cols="60" placeholder="ここに暗号化したい文章を入力"></textarea>
</p>
<p>
<label for="pwEnc">合言葉</label><br>
<input type="password" id="pwEnc" autocomplete="new-password">
<button type="button" data-toggle="pwEnc">表示</button>
</p>
<p><button type="button" id="btnEnc">暗号化する</button></p>
<p id="msgEnc"></p>
<p>
<label for="cipherOut">暗号文</label><br>
<textarea id="cipherOut" rows="6" cols="60" readonly placeholder="暗号化するとここに表示されます"></textarea>
</p>
<p>
<button type="button" id="copyEnc">暗号文をコピー</button>
<button type="button" id="toDec">この暗号文を復号欄へ送る</button>
</p>

<hr>

<h2>元に戻す（復号）</h2>
<p>
<label for="cipherIn">暗号文</label><br>
<textarea id="cipherIn" rows="6" cols="60" placeholder="LUNAGS-PASS-v1. から始まる文字列を貼り付け"></textarea>
</p>
<p>
<label for="pwDec">合言葉</label><br>
<input type="password" id="pwDec" autocomplete="current-password">
<button type="button" data-toggle="pwDec">表示</button>
</p>
<p><button type="button" id="btnDec">元の文章に戻す</button></p>
<p id="msgDec"></p>
<p>
<label for="plainOut">元の文章</label><br>
<textarea id="plainOut" rows="6" cols="60" readonly placeholder="復号するとここに表示されます"></textarea>
</p>
<p><button type="button" id="copyDec">元の文章をコピー</button></p>

<hr>

<h2>仕組みと注意</h2>
<ul>
<li>これはハッシュ化ではありません。合言葉があれば元に戻せる暗号化です。</li>
<li>合言葉から鍵を作るのに PBKDF2（SHA-256 / 310,000回）、暗号化に AES-256-GCM を使っています。毎回ランダムなソルトとIVを生成するので、同じ文章・同じ合言葉でも毎回違う暗号文になります。</li>
<li>合言葉を忘れると復号できません。作った本人でも戻せません。</li>
<li>合言葉が違う、または暗号文が壊れていると復号はエラーになります。</li>
</ul>
<script>
(function(){
  "use strict";
  var PREFIX = "LUNAGS-PASS-v1.";
  var ITER = 310000, SALT_LEN = 16, IV_LEN = 12;
  var enc = new TextEncoder(), dec = new TextDecoder();
  var $ = function(id){ return document.getElementById(id); };
  function b64encode(bytes){
    var s = "", i;
    for (i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function b64decode(str){
    var bin = atob(str), out = new Uint8Array(bin.length), i;
    for (i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function deriveKey(password, salt){
    var base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: salt, iterations: ITER, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encryptText(plain, password){
    var salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
    var iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
    var key = await deriveKey(password, salt);
    var ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, enc.encode(plain)));
    var all = new Uint8Array(SALT_LEN + IV_LEN + ct.length);
    all.set(salt, 0); all.set(iv, SALT_LEN); all.set(ct, SALT_LEN + IV_LEN);
    return PREFIX + b64encode(all);
  }
  async function decryptText(text, password){
    var body = text.trim();
    if (body.indexOf(PREFIX) === 0) body = body.slice(PREFIX.length);
    body = body.replace(/\s+/g, "");
    var all = b64decode(body);
    if (all.length <= SALT_LEN + IV_LEN) throw new Error("short");
    var salt = all.subarray(0, SALT_LEN);
    var iv = all.subarray(SALT_LEN, SALT_LEN + IV_LEN);
    var ct = all.subarray(SALT_LEN + IV_LEN);
    var key = await deriveKey(password, salt);
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv }, key, ct);
    return dec.decode(pt);
  }
  function setMsg(el, text){ el.textContent = text; }
  document.querySelectorAll("[data-toggle]").forEach(function(btn){
    btn.addEventListener("click", function(){
      var input = $(btn.getAttribute("data-toggle"));
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "隠す" : "表示";
    });
  });
  $("btnEnc").addEventListener("click", async function(){
    var plain = $("plain").value, pw = $("pwEnc").value, msg = $("msgEnc");
    if (!plain) return setMsg(msg, "元の文章を入力してください。");
    if (!pw) return setMsg(msg, "合言葉を入力してください。");
    setMsg(msg, "");
    try {
      $("cipherOut").value = await encryptText(plain, pw);
      setMsg(msg, "暗号化しました。");
    } catch (e) {
      setMsg(msg, "暗号化に失敗しました。HTTPS / localhost が必要です。");
    }
  });
  $("btnDec").addEventListener("click", async function(){
    var text = $("cipherIn").value, pw = $("pwDec").value, msg = $("msgDec");
    if (!text.trim()) return setMsg(msg, "暗号文を貼り付けてください。");
    if (!pw) return setMsg(msg, "合言葉を入力してください。");
    setMsg(msg, "");
    try {
      $("plainOut").value = await decryptText(text, pw);
      setMsg(msg, "元に戻しました。");
    } catch (e) {
      $("plainOut").value = "";
      setMsg(msg, "戻せませんでした。合言葉が違うか、暗号文が壊れています。");
    }
  });
  function copyTo(id, msgEl, label){
    var v = $(id).value;
    if (!v) return setMsg($(msgEl), "コピーする内容がまだありません。");
    navigator.clipboard.writeText(v).then(function(){
      setMsg($(msgEl), label + "をコピーしました。");
    }).catch(function(){
      $(id).select(); document.execCommand("copy");
      setMsg($(msgEl), label + "をコピーしました。");
    });
  }
  $("copyEnc").addEventListener("click", function(){ copyTo("cipherOut", "msgEnc", "暗号文"); });
  $("copyDec").addEventListener("click", function(){ copyTo("plainOut", "msgDec", "元の文章"); });
  $("toDec").addEventListener("click", function(){
    if (!$("cipherOut").value) return setMsg($("msgEnc"), "まず暗号化してください。");
    $("cipherIn").value = $("cipherOut").value;
    if ($("pwEnc").value && !$("pwDec").value) $("pwDec").value = $("pwEnc").value;
  });
})();
</script>
</body>
</html>`;
