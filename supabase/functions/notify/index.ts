// Funzione Supabase "notify": manda la notifica sul telefono per nuovi messaggi, documenti e avvisi.
// La chiama il database (trigger docs_notify). Le chiavi sono nella tabella app_config.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const pname = (p: any) =>
  p ? ((p.nome || p.cognome) ? `${p.nome || ""} ${p.cognome || ""}`.trim() : (p.nominativo || "Condomino")) : "Condomino";
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

Deno.serve(async (req) => {
  const { data: cfgRows, error: cfgErr } = await sb.from("app_config").select("key,value");
  if (cfgErr) return new Response(cfgErr.message, { status: 500 });
  const C: Record<string, string> = Object.fromEntries((cfgRows || []).map((r: any) => [r.key, r.value]));
  if (!C.notify_secret || req.headers.get("x-notify-secret") !== C.notify_secret) {
    return new Response("non autorizzato", { status: 401 });
  }
  webpush.setVapidDetails(C.vapid_subject || "mailto:ing.ernestobruno@gmail.com", C.vapid_public, C.vapid_private);

  const { col, data } = await req.json();
  if (!data || data.deletedAt) return new Response("ok");

  const { data: peopleRows } = await sb.from("docs").select("id,data").eq("col", "people");
  const people: Record<string, any> = Object.fromEntries((peopleRows || []).map((r: any) => [r.id, r.data]));
  const condo = "Casiraghi 600";

  let recipients: string[] | null = null; // null = tutti
  let exclude = "";
  let title = "", body = "", url = "./", tag = col;

  if (col === "messages") {
    exclude = data.from || "";
    const who = pname(people[data.from]);
    const att = (data.att || []).length ? " 📎" : "";
    body = cut(String(data.text || (att ? "Allegato" : "")), 140) + att;
    if (String(data.ch || "").startsWith("dm~")) {
      recipients = String(data.ch).slice(3).split("~").filter((x) => x !== data.from);
      title = `Messaggio privato da ${who}`;
      url = "./#chat";
      tag = "dm-" + data.from;
    } else {
      title = `${who} nella chat del condominio`;
      url = "./#chat";
      tag = "chat-generale";
    }
  } else if (col === "docs") {
    exclude = data.by || "";
    title = "Nuovo documento";
    body = cut(String(data.title || "Documento"), 140) + (data.year ? ` (${data.year})` : "");
    url = "./#documenti";
    tag = "doc";
  } else if (col === "notices") {
    exclude = data.author || "";
    title = data.pin ? "📌 Nuovo avviso importante" : "Nuovo avviso in bacheca";
    body = cut(String(data.title || ""), 140);
    url = "./#bacheca";
    tag = "notice";
  } else if (col === "tickets") {
    // nuovo guasto: solo a chi gestisce l'app e ai consiglieri
    exclude = data.by || "";
    recipients = Object.keys(people).filter((id) => ["amministratore", "consigliere"].includes(people[id]?.ruolo));
    title = "Nuova segnalazione guasto";
    body = cut([data.title, data.place].filter(Boolean).join(" · "), 140);
    url = "./#guasti";
    tag = "guasti";
  } else {
    return new Response("ok");
  }

  let q = sb.from("push_subs").select("endpoint,person_id,sub");
  if (recipients) q = q.in("person_id", recipients.length ? recipients : ["-"]);
  const { data: subs } = await q;
  const payload = JSON.stringify({ title, body, url, tag, condo });

  let sent = 0, removed = 0;
  await Promise.all((subs || []).filter((s: any) => s.person_id !== exclude).map(async (s: any) => {
    try {
      await webpush.sendNotification(s.sub, payload, { TTL: 86400, urgency: "normal" });
      sent++;
    } catch (e: any) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) {
        await sb.from("push_subs").delete().eq("endpoint", s.endpoint);
        removed++;
      }
    }
  }));
  return new Response(JSON.stringify({ sent, removed }), { headers: { "Content-Type": "application/json" } });
});
