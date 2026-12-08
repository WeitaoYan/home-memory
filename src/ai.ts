export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"

export interface AiRunner {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>
}

// Tolerant JSON extraction: strip fences, parse whole text, else grab the
// first {...} block. Same approach as the culture-site trip planner.
export function extractJson(text: string): Record<string, unknown> | null {
  if (typeof text !== "string") return null
  const clean = text.replace(/```(?:json)?/gi, "").trim()
  try {
    const parsed = JSON.parse(clean) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* fall through */
  }
  const match = clean.match(/\{[\s\S]*\}/)
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as unknown
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }
  return null
}

async function callModel(ai: AiRunner, system: string, userText: string): Promise<string> {
  const out = (await ai.run(MODEL, {
    messages: [
      { content: system, role: "system" },
      { content: userText, role: "user" },
    ],
    temperature: 0.2,
  })) as { choices?: Array<{ message?: { content?: string } }>; response?: string }
  const text = out?.choices?.[0]?.message?.content ?? out?.response ?? ""
  return text.trim()
}

export interface ParsedStorage {
  name: string
  note: string
  room: string
  spot: string
}

const STORE_SYSTEM = [
  "你是一个物品存放信息提取器。用户说一句话，说明把某件东西放在了哪里。",
  "你只返回一个 JSON 对象，不要解释，不要加围栏。",
  "字段：name（物品名，简短）、room（房间，如：书房/卧室/客厅/厨房/玄关/阳台/卫生间/储藏间/车库；如果用户没提房间，填\"\"）、spot（具体位置，如：抽屉第二格/衣柜顶层/鞋柜上层；如果没提，填\"\"）、note（其他补充，如：放在蓝色盒子里；没有填\"\"）。",
  "如果用户的话里没有明确的存放信息，返回 {\"error\":\"no-storage-info\"}。",
  "示例：输入\"护照放在书房抽屉第二格\"，输出 {\"name\":\"护照\",\"room\":\"书房\",\"spot\":\"抽屉第二格\",\"note\":\"\"}。",
].join("\n")

export async function parseStorage(ai: AiRunner, text: string): Promise<ParsedStorage | null> {
  const raw = await callModel(ai, STORE_SYSTEM, text)
  const data = extractJson(raw)
  if (!data || typeof data.name !== "string" || data.name.trim() === "") return null
  return {
    name: String(data.name).trim(),
    note: typeof data.note === "string" ? String(data.note).trim() : "",
    room: typeof data.room === "string" ? String(data.room).trim() : "",
    spot: typeof data.spot === "string" ? String(data.spot).trim() : "",
  }
}

const QUERY_SYSTEM = [
  "你是一个找东西的助手。用户问某件东西在哪里。",
  "你只返回一个 JSON 对象，不要解释，不要加围栏。",
  "字段：item（用户要找的物品名，简短；如果用户不是在找东西，填 null）。",
  "示例：输入\"护照在哪？\"，输出 {\"item\":\"护照\"}。输入\"你好\"，输出 {\"item\":null}。",
].join("\n")

export async function parseQuery(ai: AiRunner, text: string): Promise<string | null> {
  const raw = await callModel(ai, QUERY_SYSTEM, text)
  const data = extractJson(raw)
  if (!data || typeof data.item !== "string" || data.item.trim() === "") return null
  return String(data.item).trim()
}
