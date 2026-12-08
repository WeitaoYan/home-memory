import { Directory } from "./Directory"
import { FamilyStore } from "./FamilyStore"
import { parseQuery, parseStorage } from "./ai"

export { Directory, FamilyStore }

interface Env {
  AI: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> }
  DIRECTORY: DurableObjectNamespace
  FAMILY_STORE: DurableObjectNamespace
}

interface AuthedUser {
  email: string
  id: string
  username: string
}

const AUTH_BASE = "https://auth.ikber.cc"
const HOME_URL = "https://home.ikber.cc/"

// favicon：复用 auth 站同款 ikber.cc 图标（内嵌 base64，避免浏览器默认请求 404）
const FAVICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAFiUAABYlAUlSJPAAAAGHaVRYdFhNTDpjb20uYWRvYmUueG1wAAAAAAA8P3hwYWNrZXQgYmVnaW49J++7vycgaWQ9J1c1TTBNcENlaGlIenJlU3pOVGN6a2M5ZCc/Pg0KPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+PHJkZjpSREYgeG1sbnM6cmRmPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjIj48cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0idXVpZDpmYWY1YmRkNS1iYTNkLTExZGEtYWQzMS1kMzNkNzUxODJmMWIiIHhtbG5zOnRpZmY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vdGlmZi8xLjAvIj48dGlmZjpPcmllbnRhdGlvbj4xPC90aWZmOk9yaWVudGF0aW9uPjwvcmRmOkRlc2NyaXB0aW9uPjwvcmRmOlJERj48L3g6eG1wbWV0YT4NCjw/eHBhY2tldCBlbmQ9J3cnPz4slJgLAAACTElEQVR4Xu2YMU7DMBSGXxlZygXK0qELElNVxFB17iV6AmYO0hNwA6bOjCCmSl06s3QEBtaykMo82S/P9m8nafxJGfJsJ/k/O0nTwfF6ciRfdnteaY6bCa94ccELfaMI4IVa2rT8AegF7PZnF57UAs4weIVOwBlTBPBC3ygCeKFvFAG8YCXy93abGXh/DLXpNwFgYnQrwARw0jbhL+DMKAJ4oW8UAbzQN/xfgyEoXp2f3890df/Iy8nJI8Dg7emFl4iIaLZa8FIWst4CrvBU05aSbAI0ATV90GQR4BPMpy+C5AJCAoWMCSW5ABez1aKxB59JUgGumTSDuyS4xqJJJsAVwBbYViPhGEiSCEBeOPJYNuACpAt2zTTVtEnHjAUqQLpQKWCF1Ec6dgxQAS6kYByfvghgAlwzFBLINcZ1jhggH0MpLkzCJSiE6BWQOzyBzxktoOsUAbzgC/J+1II8J+QhyNHeozyIZhwfE0v0CuBoQlSYfbXjtP20wAV0jSKAF1IwC/zzI2SML1kEtJneC4h+DW5ef3ipEZZ3l7ykIskKWH58nTaO1NYEcAE8mLkvtVX7kpyH99vThgIuIBQemu/z0Hw/lGwCeCATqY2AYW1kE2BjMxqK4dHL3QZUgBTGhtR/fJjz0j/W0y0vBQEVYKNulm3kCk85BPiSMzy1ScD4MBfDr6dbeHjKIUCz/KXglGDWTaACNqOhuG+jyfCEFkB/oastltThKdfHkHkbcDG293xI8NCPoSwC6jAlhISnrgtA0JiArgN/CHaNX4rq6Jg7HHUlAAAAAElFTkSuQmCC'
const INVITE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

function loginUrl(): string {
  return `${AUTH_BASE}/login?redirect=${encodeURIComponent(HOME_URL)}`
}

// Verify the login by forwarding the browser's cookie to auth.ikber.cc /me,
// the same pattern the ikber.cc leaderboard uses. No shared secret needed.
async function getAuthedUser(request: Request): Promise<AuthedUser | null> {
  const cookie = request.headers.get("Cookie")
  if (!cookie) return null
  try {
    const res = await fetch(`${AUTH_BASE}/me`, { headers: { cookie } })
    if (!res.ok) return null
    const body = (await res.json()) as { data?: { email?: string; id?: string; username?: string } }
    if (!body?.data?.id) return null
    return {
      email: body.data.email ?? "",
      id: body.data.id,
      username: body.data.username ?? "",
    }
  } catch {
    return null
  }
}

function directoryStub(env: Env): DurableObjectStub {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"))
}

async function callDo(stub: DurableObjectStub, path: string, init?: RequestInit): Promise<Response> {
  return stub.fetch(new Request(`https://do${path}`, init))
}

async function doJson(stub: DurableObjectStub, path: string, body?: unknown, method = "POST"): Promise<Record<string, unknown>> {
  const res = await callDo(
    stub,
    path,
    body === undefined
      ? { method: "GET" }
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method },
  )
  return (await res.json().catch(() => ({}))) as Record<string, unknown>
}

async function getFamilyId(env: Env, userId: string): Promise<string | null> {
  const data = await doJson(directoryStub(env), "/family-of", { userId })
  return typeof data.familyId === "string" ? data.familyId : null
}

function familyStub(env: Env, familyId: string): DurableObjectStub {
  return env.FAMILY_STORE.get(env.FAMILY_STORE.idFromName(familyId))
}

function makeInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return [...bytes].map((b) => INVITE_ALPHABET[b % INVITE_ALPHABET.length]).join("")
}

function fmtLoc(room: string, spot: string): string {
  if (room && spot) return `${room}·${spot}`
  return room || spot || "没写具体位置"
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } })
    }

    if (url.pathname === "/favicon.ico" && request.method === "GET") {
      const bytes = Uint8Array.from(atob(FAVICON_B64), (ch) => ch.charCodeAt(0))
      return new Response(bytes, {
        headers: { "Cache-Control": "public, max-age=86400", "content-type": "image/png" },
      })
    }

    if (url.pathname === "/api/me" && request.method === "GET") {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ loginUrl: loginUrl(), user: null }, { status: 401 })
      const familyId = await getFamilyId(env, user.id)
      return Response.json({ familyId, user })
    }

    if (url.pathname === "/api/family" && request.method === "GET") {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ error: "unauthorized", loginUrl: loginUrl() }, { status: 401 })
      const familyId = await getFamilyId(env, user.id)
      if (!familyId) return Response.json({ family: null })
      const info = await doJson(familyStub(env, familyId), "/info", undefined, "GET")
      return Response.json({ family: { id: familyId, ...info } })
    }

    if (url.pathname === "/api/family/create" && request.method === "POST") {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ error: "unauthorized", loginUrl: loginUrl() }, { status: 401 })
      const existing = await getFamilyId(env, user.id)
      if (existing) return Response.json({ error: "already-in-family" }, { status: 409 })
      const body = (await request.json().catch(() => null)) as { name?: unknown } | null
      const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : "我家"
      const familyId = `fam_${crypto.randomUUID().slice(0, 8)}`
      const inviteCode = makeInviteCode()
      await doJson(directoryStub(env), "/register-invite", { code: inviteCode, familyId })
      const init = await doJson(familyStub(env, familyId), "/init", {
        inviteCode,
        name,
        userId: user.id,
        username: user.username,
      })
      if (!init.ok) return Response.json({ error: "init-failed" }, { status: 500 })
      await doJson(directoryStub(env), "/map-user", { familyId, userId: user.id })
      return Response.json({ familyId, inviteCode, name, ok: true })
    }

    if (url.pathname === "/api/family/join" && request.method === "POST") {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ error: "unauthorized", loginUrl: loginUrl() }, { status: 401 })
      const body = (await request.json().catch(() => null)) as { code?: unknown } | null
      const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : ""
      if (!code) return Response.json({ error: "empty-code" }, { status: 400 })
      const lookup = await doJson(directoryStub(env), "/lookup-invite", { code })
      const familyId = typeof lookup.familyId === "string" ? lookup.familyId : null
      if (!familyId) return Response.json({ error: "bad-code" }, { status: 404 })
      await doJson(familyStub(env, familyId), "/add-member", { userId: user.id, username: user.username })
      await doJson(directoryStub(env), "/map-user", { familyId, userId: user.id })
      return Response.json({ familyId, ok: true })
    }

    if (url.pathname === "/api/family/rename" && request.method === "POST") {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ error: "unauthorized", loginUrl: loginUrl() }, { status: 401 })
      const familyId = await getFamilyId(env, user.id)
      if (!familyId) return Response.json({ error: "no-family" }, { status: 403 })
      const body = (await request.json().catch(() => null)) as { name?: unknown } | null
      const name = typeof body?.name === "string" ? body.name.trim() : ""
      if (!name) return Response.json({ error: "empty-name" }, { status: 400 })
      await doJson(familyStub(env, familyId), "/rename", { name })
      return Response.json({ ok: true })
    }

    // ---- items (require login + family membership) ----
    const requireFamily = async (): Promise<{ familyId: string; user: AuthedUser } | Response> => {
      const user = await getAuthedUser(request)
      if (!user) return Response.json({ error: "unauthorized", loginUrl: loginUrl() }, { status: 401 })
      const familyId = await getFamilyId(env, user.id)
      if (!familyId) return Response.json({ error: "no-family" }, { status: 403 })
      return { familyId, user }
    }

    if (url.pathname === "/api/items" && request.method === "GET") {
      const auth = await requireFamily()
      if (auth instanceof Response) return auth
      const q = url.searchParams.get("q") ?? ""
      const room = url.searchParams.get("room") ?? ""
      const params = new URLSearchParams()
      if (q) params.set("q", q)
      if (room) params.set("room", room)
      const res = await callDo(familyStub(env, auth.familyId), `/items?${params.toString()}`, { method: "GET" })
      return new Response(await res.text(), { headers: { "content-type": "application/json" }, status: res.status })
    }

    if (url.pathname === "/api/items" && request.method === "POST") {
      const auth = await requireFamily()
      if (auth instanceof Response) return auth
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
      let parsed: { name: string; note: string; room: string; spot: string } | null = null
      if (typeof body?.text === "string" && body.text.trim()) {
        parsed = await parseStorage(env.AI, body.text.trim())
        if (!parsed) {
          return Response.json({ error: "parse-failed", message: "没从这句话里看出存放信息，换个说法试试，比如「护照放在书房抽屉第二格」。" }, { status: 400 })
        }
      } else if (typeof body?.name === "string" && body.name.trim()) {
        parsed = {
          name: body.name.trim(),
          note: typeof body.note === "string" ? body.note.trim() : "",
          room: typeof body.room === "string" ? body.room.trim() : "",
          spot: typeof body.spot === "string" ? body.spot.trim() : "",
        }
      } else {
        return Response.json({ error: "empty" }, { status: 400 })
      }
      const res = await callDo(familyStub(env, auth.familyId), "/items", {
        body: JSON.stringify({ ...parsed, byId: auth.user.id, byName: auth.user.username }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
      return new Response(await res.text(), { headers: { "content-type": "application/json" }, status: res.status })
    }

    const itemAction = url.pathname.match(/^\/api\/items\/([^/]+)\/(move|delete|history)$/)
    if (itemAction) {
      const auth = await requireFamily()
      if (auth instanceof Response) return auth
      const [, itemId, action] = itemAction
      if (action === "history" && request.method === "GET") {
        const res = await callDo(familyStub(env, auth.familyId), `/items/${itemId}/history`, { method: "GET" })
        return new Response(await res.text(), { headers: { "content-type": "application/json" }, status: res.status })
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
      const res = await callDo(familyStub(env, auth.familyId), `/items/${itemId}/${action}`, {
        body: JSON.stringify({ ...(body ?? {}), byId: auth.user.id, byName: auth.user.username }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
      return new Response(await res.text(), { headers: { "content-type": "application/json" }, status: res.status })
    }

    if (url.pathname === "/api/ask" && request.method === "POST") {
      const auth = await requireFamily()
      if (auth instanceof Response) return auth
      const body = (await request.json().catch(() => null)) as { text?: unknown } | null
      const text = typeof body?.text === "string" ? body.text.trim() : ""
      if (!text) return Response.json({ answer: "你想找什么？", found: false })
      const itemName = await parseQuery(env.AI, text)
      if (!itemName) {
        return Response.json({ answer: "我没理解你在找什么，换个说法试试，比如「护照在哪？」。", found: false })
      }
      const res = await callDo(familyStub(env, auth.familyId), `/items?q=${encodeURIComponent(itemName)}`, { method: "GET" })
      const data = (await res.json().catch(() => null)) as { items?: Array<{ name: string; note: string; room: string; spot: string; created_by_name: string; created_at: number; updated_at: number }> } | null
      const items = data?.items ?? []
      if (!items.length) {
        return Response.json({ answer: `没找到叫「${itemName}」的东西，换个说法试试，或者现在记一条。`, found: false, itemName })
      }
      if (items.length === 1) {
        const it = items[0]
        const when = new Date(it.updated_at).toLocaleDateString("zh-CN")
        const answer = `「${it.name}」在${fmtLoc(it.room, it.spot)}。${it.note ? `备注：${it.note}。` : ""}（${it.created_by_name} ${when}记的）`
        return Response.json({ answer, found: true, itemName, items })
      }
      const lines = items.map((it) => `「${it.name}」在${fmtLoc(it.room, it.spot)}`).join("\n")
      return Response.json({ answer: `找到 ${items.length} 个相关的：\n${lines}`, found: true, itemName, items })
    }

    if (url.pathname === "/ws") {
      const user = await getAuthedUser(request)
      if (!user) return new Response("unauthorized", { status: 401 })
      const familyId = await getFamilyId(env, user.id)
      if (!familyId) return new Response("no family", { status: 403 })
      return familyStub(env, familyId).fetch(new Request("https://do/ws", request))
    }

    return new Response("not found", { status: 404 })
  },
}

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>家里东西在哪</title>
<style>
  * { box-sizing: border-box; }
  :root { --accent: #C2410C; --accent-soft: #FFF1E6; --bg: #FAF7F2; --card: #fff; --ink: #1C1917; --muted: #78716C; --line: #E7E0D6; }
  body { font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 640px; margin: 0 auto; padding: 20px 16px 40px; line-height: 1.6; color: var(--ink); background: var(--bg); }
  header.app { display: flex; align-items: center; gap: 12px; margin: 4px 0 2px; }
  header.app .logo { width: 46px; height: 46px; border-radius: 14px; background: var(--accent); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  header.app h1 { font-size: 21px; margin: 0; line-height: 1.25; }
  .sub { color: var(--muted); font-size: 14px; margin: 0 0 16px; }
  .section { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px; margin: 12px 0; box-shadow: 0 1px 3px rgba(28,25,23,.05); }
  .section h2 { font-size: 16px; margin: 0 0 10px; }
  .section h2 .hint { font-weight: 400; color: var(--muted); font-size: 13px; }
  input, button { font-size: 16px; padding: 13px 14px; border-radius: 12px; border: 1px solid #D6D3D1; }
  input { width: 100%; background: #fff; }
  input:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: var(--accent); }
  button { background: var(--accent); color: #fff; border: none; cursor: pointer; font-weight: 600; }
  button:disabled { opacity: .55; cursor: default; }
  button.secondary { background: #F5F1EB; color: var(--ink); }
  button.danger { background: #fff; color: #C00; border: 1px solid #FECACA; }
  button.armed { background: #DC2626; color: #fff; border-color: #DC2626; }
  .row { display: flex; gap: 8px; margin: 10px 0; }
  .row input { flex: 1; min-width: 0; }
  .row button { flex-shrink: 0; }
  .stack { display: flex; flex-direction: column; gap: 8px; margin: 10px 0; }
  #answer { background: var(--accent-soft); border-radius: 12px; padding: 13px 14px; margin: 12px 0 0; white-space: pre-line; display: none; font-size: 16px; }
  #answer .quick { margin-top: 10px; }
  .chip { display: inline-block; padding: 8px 15px; margin: 4px 4px 4px 0; border-radius: 999px; border: 1px solid var(--line); background: #fff; cursor: pointer; font-size: 15px; }
  .chip.on { background: var(--ink); color: #fff; border-color: var(--ink); }
  .chip .n { opacity: .65; font-size: 13px; margin-left: 2px; }
  .item { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; margin: 10px 0; box-shadow: 0 1px 3px rgba(28,25,23,.05); }
  .item .name { font-weight: 700; font-size: 17px; }
  .item .loc { display: inline-block; background: var(--accent-soft); color: var(--accent); font-weight: 600; border-radius: 999px; padding: 3px 12px; font-size: 14px; margin: 6px 0 2px; }
  .item .note { color: #44403C; font-size: 14px; }
  .item .meta { color: var(--muted); font-size: 13px; margin-top: 4px; }
  .item .ops { margin-top: 10px; display: flex; gap: 8px; }
  .item .ops button { padding: 7px 13px; font-size: 14px; border-radius: 999px; }
  .item .hist { font-size: 13px; color: var(--muted); margin-top: 10px; display: none; background: #FAF7F2; border-radius: 10px; padding: 10px 12px; }
  .item .moveform { display: none; margin-top: 10px; }
  .item .moveform input { padding: 10px 12px; margin-bottom: 8px; }
  #toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); background: #1C1917; color: #fff; padding: 11px 20px; border-radius: 999px; display: none; font-size: 15px; box-shadow: 0 4px 16px rgba(0,0,0,.2); max-width: 90vw; text-align: center; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px; margin: 12px 0; box-shadow: 0 1px 3px rgba(28,25,23,.05); }
  .invite { display: inline-block; background: #FAF7F2; border: 1px dashed #D6D3D1; border-radius: 8px; padding: 4px 12px; font-size: 17px; letter-spacing: 2px; font-weight: 700; }
  .muted { color: var(--muted); font-size: 14px; }
  .hidden { display: none; }
  footer { margin-top: 28px; font-size: 13px; color: var(--muted); text-align: center; }
  footer a { color: var(--accent); text-decoration: none; }
  .empty { text-align: center; color: var(--muted); padding: 28px 12px; }
  details.form-toggle { margin-top: 4px; }
  details.form-toggle summary { cursor: pointer; color: var(--accent); font-size: 15px; padding: 6px 0; }
</style>
</head>
<body>
<header class="app">
  <div class="logo"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/></svg></div>
  <div><h1>家里东西在哪</h1></div>
</header>
<p class="sub">全家共用一个记忆体：东西放哪了，记一句就能找到。</p>

<div id="loading">正在确认登录…</div>

<div id="login-view" class="hidden">
  <div class="card" style="text-align:center;padding:28px 16px">
    <p style="font-size:17px;font-weight:700;margin:0 0 4px">要先登录才能用家里的记忆体</p>
    <p class="muted">用 ikber 账号登录，没有账号可以在登录页注册。<br>登录后会自动回到这里。</p>
    <p><button id="login-btn">去登录（ikber 账号）</button></p>
  </div>
</div>

<div id="nofamily-view" class="hidden">
  <div class="card">
    <p class="muted">已登录：<span id="nf-user"></span></p>
    <p>你还没有加入任何家庭。创建一个家庭，或者输入家人给你的邀请码加入。</p>
    <div class="row"><input id="family-name" placeholder="家庭名字，比如：我家" value="我家"><button id="create-family">创建家庭</button></div>
    <div class="row"><input id="invite-code" placeholder="邀请码，比如：K7M2QX" style="text-transform:uppercase"><button id="join-family" class="secondary">加入</button></div>
  </div>
</div>

<div id="main-view" class="hidden">
  <p class="muted"><span id="family-label"></span> · <span id="user-label"></span> · <button id="logout-btn" class="secondary" style="padding:4px 10px;font-size:13px">退出</button></p>

  <div class="section">
    <h2>找东西 <span class="hint">问一句就知道放哪了</span></h2>
    <div class="row"><input id="ask-input" placeholder="护照在哪？" autocomplete="off"><button id="ask-btn">问</button></div>
    <div id="answer"></div>
  </div>

  <div class="section">
    <h2>记东西 <span class="hint">一句话就行</span></h2>
    <div class="row"><input id="add-input" placeholder="护照放在书房抽屉第二格" autocomplete="off"><button id="add-btn">记下来</button></div>
    <details class="form-toggle" id="form-toggle"><summary>或者按表格记</summary>
      <div class="stack"><input id="f-name" placeholder="物品名"><input id="f-room" placeholder="房间"><input id="f-spot" placeholder="具体位置"><input id="f-note" placeholder="备注（可选，比如：蓝色盒子里）"></div>
      <div class="row"><button id="add-form-btn" class="secondary">按表格记下来</button></div>
    </details>
  </div>

  <div id="rooms" style="margin:14px 2px 4px"></div>
  <div id="list"></div>

  <div class="card">
    <b>家庭</b>
    <p>邀请码：<span class="invite" id="invite-code-show"></span> <button id="copy-code" class="secondary" style="padding:6px 12px;font-size:13px">复制</button></p>
    <p class="muted">把邀请码发给家人，他们登录后输入邀请码就能加入同一个记忆体。</p>
    <p class="muted">成员：<span id="members"></span></p>
    <p><button id="rename-btn" class="secondary" style="padding:7px 13px;font-size:14px">改家庭名字</button></p>
  </div>
</div>

<footer>东西的位置以这里记的为准；问一句找不到时，它会老实说没找到，不会瞎猜。<br><a href="https://ikber.cc/">← 返回 ikber.cc</a></footer>
<div id="toast"></div>

<script>
  const $ = (id) => document.getElementById(id);
  let me = null, family = null, currentRoom = '', ws = null;
  function show(id) { ['loading','login-view','nofamily-view','main-view'].forEach(v => $(v).classList.toggle('hidden', v !== id)); }
  function toast(t) { const el = $('toast'); el.textContent = t; el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2500); }
  async function api(path, opts) {
    const r = await fetch(path, { credentials: 'include', ...(opts || {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.message || d.error || '请求失败'); e.data = d; e.status = r.status; throw e; }
    return d;
  }
  function fmtDate(ts) { return new Date(ts).toLocaleDateString('zh-CN'); }
  function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

  async function loadItems() {
    const params = new URLSearchParams();
    if (currentRoom) params.set('room', currentRoom);
    const d = await api('/api/items?' + params.toString());
    const roomsEl = $('rooms');
    const total = d.rooms.reduce((s, r) => s + (r.count || 0), 0);
    roomsEl.innerHTML = '<span class="chip' + (currentRoom === '' ? ' on' : '') + '" data-room="">全部<span class="n">' + total + '</span></span>' +
      d.rooms.map(r => '<span class="chip' + (currentRoom === r.room ? ' on' : '') + '" data-room="' + esc(r.room) + '">' + esc(r.room) + '<span class="n">' + r.count + '</span></span>').join('');
    roomsEl.querySelectorAll('.chip').forEach(c => c.onclick = () => { currentRoom = c.dataset.room; loadItems(); });
    const list = $('list');
    if (!d.items.length) { list.innerHTML = '<div class="empty">这里还没有记录<br>上面记一句试试，比如：护照放在书房抽屉第二格</div>'; return; }
    list.innerHTML = d.items.map(it => {
      const loc = (it.room && it.spot) ? it.room + '·' + it.spot : (it.room || it.spot || '没写具体位置');
      return '<div class="item" data-id="' + it.id + '">' +
        '<div class="name">' + esc(it.name) + '</div>' +
        '<div class="loc">' + esc(loc) + '</div>' +
        (it.note ? '<div class="note">' + esc(it.note) + '</div>' : '') +
        '<div class="meta">' + esc(it.created_by_name) + ' · ' + fmtDate(it.updated_at) + '记的</div>' +
        '<div class="ops"><button class="secondary move-btn">改位置</button><button class="secondary hist-btn">历史</button><button class="danger del-btn">删除</button></div>' +
        '<div class="moveform"><input class="m-room" placeholder="房间" value="' + esc(it.room) + '"><input class="m-spot" placeholder="具体位置" value="' + esc(it.spot) + '"><button class="move-save">保存新位置</button></div>' +
        '<div class="hist"></div>' +
        '</div>';
    }).join('');
    list.querySelectorAll('.item').forEach(el => {
      const id = el.dataset.id;
      el.querySelector('.move-btn').onclick = () => { const f = el.querySelector('.moveform'); f.style.display = f.style.display === 'block' ? 'none' : 'block'; };
      el.querySelector('.move-save').onclick = async () => {
        const room = el.querySelector('.m-room').value.trim(), spot = el.querySelector('.m-spot').value.trim();
        await api('/api/items/' + id + '/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room, spot }) });
        toast('位置已更新'); loadItems();
      };
      el.querySelector('.hist-btn').onclick = async () => {
        const h = el.querySelector('.hist');
        if (h.style.display === 'block') { h.style.display = 'none'; return; }
        const d = await api('/api/items/' + id + '/history');
        h.innerHTML = d.history.length ? d.history.map(x => esc(fmtDate(x.at)) + ' ' + esc(x.by_name) + '：' + esc(x.old_value || '（新记）') + ' → ' + esc(x.new_value)).join('<br>') : '暂无历史';
        h.style.display = 'block';
      };
      const delBtn = el.querySelector('.del-btn');
      delBtn.onclick = async () => {
        // Two-tap inline confirm (no native confirm() dialog: it is flaky in
        // automation/WebView contexts and easy to miss on mobile).
        if (delBtn.dataset.armed !== '1') {
          delBtn.dataset.armed = '1';
          delBtn.textContent = '确认删除？';
          delBtn.classList.add('armed');
          setTimeout(() => { if (delBtn.dataset.armed === '1') { delBtn.dataset.armed = ''; delBtn.textContent = '删除'; delBtn.classList.remove('armed'); } }, 8000);
          return;
        }
        delBtn.dataset.armed = '';
        delBtn.textContent = '删除';
        delBtn.classList.remove('armed');
        await api('/api/items/' + id + '/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        toast('已删除'); loadItems();
      };
    });
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host + '/ws');
    ws.onmessage = (e) => { try { const d = JSON.parse(e.data); if (d.type === 'changed') loadItems(); } catch {} };
    ws.onclose = () => setTimeout(connectWs, 5000);
  }

  async function init() {
    try {
      const d = await api('/api/me');
      me = d.user;
      $('user-label').textContent = me.username || me.email || '';
      $('nf-user').textContent = me.username || me.email || '';
      if (!d.familyId) { show('nofamily-view'); return; }
      const f = await api('/api/family');
      family = f.family;
      $('family-label').textContent = family.name || '我家';
      $('invite-code-show').textContent = family.inviteCode || '';
      $('members').textContent = (family.members || []).map(m => m.username).join('、');
      show('main-view');
      await loadItems();
      connectWs();
    } catch (e) {
      if (e.status === 401) { $('login-btn').onclick = () => { location.href = e.data.loginUrl; }; show('login-view'); }
      else { $('loading').textContent = '加载失败，请刷新重试。'; }
    }
  }

  $('create-family').onclick = async () => {
    const name = $('family-name').value.trim() || '我家';
    const d = await api('/api/family/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    toast('家庭已创建，邀请码：' + d.inviteCode);
    init();
  };
  $('join-family').onclick = async () => {
    const code = $('invite-code').value.trim().toUpperCase();
    if (!code) return;
    try { await api('/api/family/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }); toast('已加入家庭'); init(); }
    catch (e) { toast(e.data && e.data.error === 'bad-code' ? '邀请码不对，再核对一下' : '加入失败'); }
  };
  $('ask-btn').onclick = async () => {
    const text = $('ask-input').value.trim();
    if (!text) return;
    const btn = $('ask-btn');
    const ans = $('answer');
    ans.style.display = 'block'; ans.textContent = '正在找…';
    btn.disabled = true;
    try {
      const d = await api('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      ans.textContent = d.answer;
      if (!d.found && d.itemName) {
        const q = document.createElement('div');
        q.className = 'quick';
        const b = document.createElement('button');
        b.className = 'secondary';
        b.textContent = '现在记一条「' + d.itemName + '」';
        b.onclick = () => {
          $('form-toggle').open = true;
          $('f-name').value = d.itemName;
          $('form-toggle').scrollIntoView({ behavior: 'smooth', block: 'center' });
          $('f-room').focus();
        };
        q.appendChild(b);
        ans.appendChild(q);
      }
    } catch (e) { ans.textContent = '问的时候出了点问题，稍后再试。'; }
    btn.disabled = false;
  };
  $('ask-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ask-btn').click(); });
  $('add-btn').onclick = async () => {
    const text = $('add-input').value.trim();
    if (!text) return;
    const btn = $('add-btn');
    btn.disabled = true; btn.textContent = '正在记…';
    try {
      const d = await api('/api/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      $('add-input').value = '';
      toast('记下了：' + d.item.name + ' 在 ' + ((d.item.room && d.item.spot) ? d.item.room + '·' + d.item.spot : (d.item.room || d.item.spot || '没写具体位置')));
      loadItems();
    } catch (e) { toast(e.data && e.data.message ? e.data.message : '没记下来，再说一遍试试'); }
    btn.disabled = false; btn.textContent = '记下来';
  };
  $('add-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('add-btn').click(); });
  $('add-form-btn').onclick = async () => {
    const name = $('f-name').value.trim();
    if (!name) { toast('先填物品名'); return; }
    const d = await api('/api/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, room: $('f-room').value.trim(), spot: $('f-spot').value.trim(), note: $('f-note').value.trim() }) });
    $('f-name').value = ''; $('f-room').value = ''; $('f-spot').value = ''; $('f-note').value = '';
    toast('记下了：' + d.item.name); loadItems();
  };
  $('copy-code').onclick = () => { navigator.clipboard && navigator.clipboard.writeText($('invite-code-show').textContent); toast('邀请码已复制'); };
  $('rename-btn').onclick = async () => {
    const name = prompt('家庭新名字：', family.name || '我家');
    if (!name || !name.trim()) return;
    await api('/api/family/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) });
    toast('已改名'); init();
  };
  $('logout-btn').onclick = async () => {
    await fetch('https://auth.ikber.cc/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    location.reload();
  };
  init();
</script>
</body>
</html>`
