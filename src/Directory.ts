// Directory: maps user ids to family ids, and invite codes to family ids.
// One instance (id "directory") serves the whole app.
export class Directory {
  private state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.state = state
    this.state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS user_family (user_id TEXT PRIMARY KEY, family_id TEXT NOT NULL)",
    )
    this.state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, family_id TEXT NOT NULL)",
    )
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null

    if (url.pathname === "/family-of" && request.method === "POST") {
      const userId = String(body?.userId ?? "")
      if (!userId) return Response.json({ familyId: null })
      const row = this.state.storage.sql
        .exec("SELECT family_id FROM user_family WHERE user_id = ?", userId)
        .toArray()[0] as { family_id?: string } | undefined
      return Response.json({ familyId: row?.family_id ?? null })
    }

    if (url.pathname === "/map-user" && request.method === "POST") {
      const userId = String(body?.userId ?? "")
      const familyId = String(body?.familyId ?? "")
      if (!userId || !familyId) return Response.json({ ok: false }, { status: 400 })
      this.state.storage.sql.exec(
        "INSERT INTO user_family (user_id, family_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET family_id = excluded.family_id",
        userId,
        familyId,
      )
      return Response.json({ ok: true })
    }

    if (url.pathname === "/register-invite" && request.method === "POST") {
      const code = String(body?.code ?? "")
      const familyId = String(body?.familyId ?? "")
      if (!code || !familyId) return Response.json({ ok: false }, { status: 400 })
      this.state.storage.sql.exec(
        "INSERT OR IGNORE INTO invites (code, family_id) VALUES (?, ?)",
        code,
        familyId,
      )
      return Response.json({ ok: true })
    }

    if (url.pathname === "/lookup-invite" && request.method === "POST") {
      const code = String(body?.code ?? "").trim()
      if (!code) return Response.json({ familyId: null })
      const row = this.state.storage.sql
        .exec("SELECT family_id FROM invites WHERE code = ?", code)
        .toArray()[0] as { family_id?: string } | undefined
      return Response.json({ familyId: row?.family_id ?? null })
    }

    return new Response("not found", { status: 404 })
  }
}
