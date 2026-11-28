// Supabase Edge Function — имейл до координатора, когато клиент приеме офертата,
// поиска промени или зададе въпрос от онлайн офертата (Додо, 28.11.2026).
//
// Вика се от тригер на offer_events (pg_net) само с { event_id }. Функцията сама чете събитието
// и го „заключва“ с notified_at, затова повторно или чуждо извикване не праща второ писмо.
// Писмото е до имейла на координатора от офертата (coEmail); ако е празен — до FALLBACK_TO.
// Reply-To е имейлът на клиента, така „Отговор“ стига направо до него.
//
// Secrets (Supabase → Edge Functions → Secrets), задават се ръчно:
//   RESEND_API_KEY — от resend.com → API Keys
//   OFFER_FROM     — по желание, напр. "Корект оферти <oferti@korekt-bg.com>" (домейнът трябва да е потвърден в Resend)
//   FALLBACK_TO    — по желание, по подразбиране d.mehov@korekt-bg.com

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") || "";
const FROM = Deno.env.get("OFFER_FROM") || "Корект оферти <oferti@korekt-bg.com>";
const FALLBACK_TO = Deno.env.get("FALLBACK_TO") || "d.mehov@korekt-bg.com";
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

const KINDS: Record<string, string> = { accept: "прие офертата", change: "иска промени", ask: "има въпрос" };

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const db = (path: string, init: RequestInit = {}) => fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
  ...init,
  headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", ...(init.headers || {}) },
});
const out = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async req => {
  if (req.method !== "POST") return out(405, { error: "POST only" });
  let id: number;
  try { id = Number((await req.json()).event_id); } catch { return out(400, { error: "bad json" }); }
  if (!Number.isSafeInteger(id) || id <= 0) return out(400, { error: "bad event_id" });
  if (!RESEND_API_KEY) return out(500, { error: "RESEND_API_KEY missing" });

  // Заключване: само първото извикване за събитието продължава.
  const claim = await db(`offer_events?id=eq.${id}&notified_at=is.null&kind=in.(accept,change,ask)&select=id,offer_id,kind,text,data,created_at`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ notified_at: new Date().toISOString() }),
  });
  const ev = (await claim.json())?.[0];
  if (!ev) return out(200, { ok: true, skipped: true });

  const offer = (await (await db(`offers?id=eq.${encodeURIComponent(ev.offer_id)}&select=id,data`)).json())?.[0];
  const d = offer?.data || {};
  const to = EMAIL.test(d.coEmail || "") ? d.coEmail : FALLBACK_TO;
  const replyTo = EMAIL.test(d.clientEmail || "") ? d.clientEmail : undefined;
  const what = KINDS[ev.kind];
  const route = [d.fromCity, d.toCity].filter(Boolean).join(" → ");
  const total = ev.kind === "accept" && ev.data?.grandWithVat ? `${ev.data.grandWithVat} € с ДДС` : "";

  const html = `<p><b>${esc(d.client || "Клиентът")}</b> ${what} по оферта <b>${esc(ev.offer_id)}</b>${route ? ` (${esc(route)})` : ""}.</p>` +
    (ev.text ? `<blockquote style="border-left:3px solid #c8102e;margin:0;padding:6px 12px;white-space:pre-wrap">${esc(ev.text)}</blockquote>` : "") +
    (total ? `<p>Сума: <b>${esc(total)}</b></p>` : "") +
    `<p>Телефон: ${esc(d.clientPhone || "—")}<br>Имейл: ${esc(d.clientEmail || "—")}</p>` +
    `<p style="color:#666;font-size:12px">${replyTo ? "„Отговор“ на това писмо отива направо до клиента." : "В офертата няма имейл на клиента — отговорете по телефона."}` +
    `${to === FALLBACK_TO && !EMAIL.test(d.coEmail || "") ? " В офертата няма имейл на координатора, затова писмото е тук." : ""}</p>`;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM, to: [to], ...(replyTo ? { reply_to: replyTo } : {}),
      subject: `${ev.offer_id}: ${d.client || "клиент"} ${what}`, html,
    }),
  });
  if (!r.ok) {
    // Не губим съобщението: отключваме, за да може да се прати пак.
    await db(`offer_events?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ notified_at: null }) });
    return out(502, { error: "resend", status: r.status, body: await r.text() });
  }
  return out(200, { ok: true, to });
});
