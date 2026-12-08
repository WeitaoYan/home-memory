// FamilyStore: one Durable Object instance per family.
// Structured storage for household items (SQLite-backed DO storage).
export interface Member {
  joined_at: number
  role: string
  user_id: string
  username: string
}

export interface Item {
  created_at: number
  created_by: string
  created_by_name: string
  id: string
  name: string
  note: string
  room: string
  spot: string
  updated_at: number
}

export interface HistoryRow {
  at: number
  by_name: string
  field: string
  item_id: string
  new_value: string
  old_value: string
}

export class FamilyStore {
  private sockets = new Set<WebSocket>()
  private state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.state = state
    const sql = this.state.storage.sql
    sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    sql.exec(
      "CREATE TABLE IF NOT EXISTS members (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL)",
    )
    sql.exec(
      "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT NOT NULL, room TEXT NOT NULL DEFAULT '', spot TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_by_name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    )
    sql.exec("CREATE INDEX IF NOT EXISTS idx_items_name ON items (name)")
    sql.exec("CREATE INDEX IF NOT EXISTS idx_items_room ON items (room)")
    sql.exec(
      "CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL, field TEXT NOT NULL, old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL, at INTEGER NOT NULL)",
    )
    sql.exec("CREATE INDEX IF NOT EXISTS idx_history_item ON history (item_id, at DESC)")
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const sql = this.state.storage.sql
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null

    if (url.pathname === "/info" && request.method === "GET") {
      return Response.json({
        inviteCode: this.getMeta("invite_code"),
        members: sql.exec("SELECT user_id, username, role, joined_at FROM members ORDER BY joined_at").toArray() as Member[],
        name: this.getMeta("name"),
      })
    }

    if (url.pathname === "/init" && request.method === "POST") {
      const name = String(body?.name ?? "我家").trim() || "我家"
      const inviteCode = String(body?.inviteCode ?? "").trim()
      const userId = String(body?.userId ?? "")
      const username = String(body?.username ?? "")
      if (!userId || !inviteCode) return Response.json({ ok: false }, { status: 400 })
      if (this.getMeta("name")) return Response.json({ ok: false, error: "already-initialized" }, { status: 409 })
      sql.exec("INSERT INTO meta (key, value) VALUES ('name', ?), ('invite_code', ?)", name, inviteCode)
      sql.exec(
        "INSERT INTO members (user_id, username, role, joined_at) VALUES (?, ?, 'owner', ?)",
        userId,
        username,
        Date.now(),
      )
      return Response.json({ ok: true })
    }

    if (url.pathname === "/rename" && request.method === "POST") {
      const name = String(body?.name ?? "").trim()
      if (!name) return Response.json({ ok: false }, { status: 400 })
      sql.exec("INSERT INTO meta (key, value) VALUES ('name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", name)
      this.broadcast()
      return Response.json({ ok: true })
    }

    if (url.pathname === "/add-member" && request.method === "POST") {
      const userId = String(body?.userId ?? "")
      const username = String(body?.username ?? "")
      if (!userId) return Response.json({ ok: false }, { status: 400 })
      sql.exec(
        "INSERT INTO members (user_id, username, role, joined_at) VALUES (?, ?, 'member', ?) ON CONFLICT(user_id) DO UPDATE SET username = excluded.username",
        userId,
        username,
        Date.now(),
      )
      this.broadcast()
      return Response.json({ ok: true })
    }

    if (url.pathname === "/items" && request.method === "GET") {
      const room = url.searchParams.get("room") ?? ""
      const q = url.searchParams.get("q") ?? ""
      let rows: Item[]
      if (q) {
        rows = sql
          .exec("SELECT * FROM items WHERE name LIKE ? ORDER BY updated_at DESC LIMIT 200", `%${q}%`)
          .toArray() as Item[]
      } else if (room) {
        rows = sql.exec("SELECT * FROM items WHERE room = ? ORDER BY updated_at DESC LIMIT 200", room).toArray() as Item[]
      } else {
        rows = sql.exec("SELECT * FROM items ORDER BY updated_at DESC LIMIT 200").toArray() as Item[]
      }
      const rooms = (sql.exec("SELECT room, COUNT(*) AS count FROM items WHERE room != '' GROUP BY room ORDER BY room").toArray() as { count: number; room: string }[])
      return Response.json({ items: rows, rooms })
    }

    if (url.pathname === "/items" && request.method === "POST") {
      const name = String(body?.name ?? "").trim()
      const room = String(body?.room ?? "").trim()
      const spot = String(body?.spot ?? "").trim()
      const note = String(body?.note ?? "").trim()
      const byId = String(body?.byId ?? "")
      const byName = String(body?.byName ?? "")
      if (!name || !byId) return Response.json({ ok: false }, { status: 400 })
      const now = Date.now()
      const id = crypto.randomUUID()
      sql.exec(
        "INSERT INTO items (id, name, room, spot, note, created_by, created_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        name,
        room,
        spot,
        note,
        byId,
        byName,
        now,
        now,
      )
      sql.exec(
        "INSERT INTO history (item_id, field, old_value, new_value, by_name, at) VALUES (?, 'created', '', ?, ?, ?)",
        id,
        room ? `${room}·${spot}` : spot,
        byName,
        now,
      )
      this.broadcast()
      const item = sql.exec("SELECT * FROM items WHERE id = ?", id).toArray()[0] as Item
      return Response.json({ item, ok: true })
    }

    const itemMatch = url.pathname.match(/^\/items\/([^/]+)\/(move|delete|history)$/)
    if (itemMatch) {
      const itemId = itemMatch[1]
      const action = itemMatch[2]
      const existing = sql.exec("SELECT * FROM items WHERE id = ?", itemId).toArray()[0] as Item | undefined
      if (!existing) return Response.json({ ok: false, error: "not-found" }, { status: 404 })

      if (action === "history" && request.method === "GET") {
        const rows = sql
          .exec("SELECT item_id, field, old_value, new_value, by_name, at FROM history WHERE item_id = ? ORDER BY at DESC LIMIT 50", itemId)
          .toArray() as HistoryRow[]
        return Response.json({ history: rows, item: existing })
      }

      if (action === "move" && request.method === "POST") {
        const room = String(body?.room ?? "").trim()
        const spot = String(body?.spot ?? "").trim()
        const byName = String(body?.byName ?? "")
        const oldLoc = existing.room ? `${existing.room}·${existing.spot}` : existing.spot
        const newLoc = room ? `${room}·${spot}` : spot
        sql.exec("UPDATE items SET room = ?, spot = ?, updated_at = ? WHERE id = ?", room, spot, Date.now(), itemId)
        sql.exec(
          "INSERT INTO history (item_id, field, old_value, new_value, by_name, at) VALUES (?, 'location', ?, ?, ?, ?)",
          itemId,
          oldLoc,
          newLoc,
          byName,
          Date.now(),
        )
        this.broadcast()
        const item = sql.exec("SELECT * FROM items WHERE id = ?", itemId).toArray()[0] as Item
        return Response.json({ item, ok: true })
      }

      if (action === "delete" && request.method === "POST") {
        const byName = String(body?.byName ?? "")
        sql.exec("DELETE FROM items WHERE id = ?", itemId)
        sql.exec(
          "INSERT INTO history (item_id, field, old_value, new_value, by_name, at) VALUES (?, 'deleted', ?, '', ?, ?)",
          itemId,
          existing.room ? `${existing.room}·${existing.spot}` : existing.spot,
          byName,
          Date.now(),
        )
        this.broadcast()
        return Response.json({ ok: true })
      }
    }

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("expected websocket", { status: 426 })
      }
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      this.state.acceptWebSocket(server)
      this.sockets.add(server)
      return new Response(null, { status: 101, webSocket: client })
    }

    return new Response("not found", { status: 404 })
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.sockets.delete(ws)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.sockets.delete(ws)
  }

  private getMeta(key: string): string {
    const row = this.state.storage.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0] as
      | { value?: string }
      | undefined
    return row?.value ?? ""
  }

  private broadcast(): void {
    const data = JSON.stringify({ type: "changed" })
    for (const ws of this.sockets) {
      try {
        ws.send(data)
      } catch {
        this.sockets.delete(ws)
      }
    }
  }
}
