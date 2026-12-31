// Funzione Supabase "jobs": lavori automatici del condominio.
// - a raccolta chiusa invia per email il file CSV delle autoletture
// - a 3 giorni e a 1 giorno dalla chiusura manda un promemoria (messaggio privato + notifica) a chi manca
// - il giorno di apertura della raccolta pubblica un avviso in bacheca
// - ogni lunedì invia all'amministratore il backup completo dell'archivio
// La chiama il database ogni mattina (pg_cron) o l'amministratore dai pulsanti dell'app.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const DEFAULT_EMAIL = "ing.ernestobruno@gmail.com";
const MESI = ["Gennaio","Febbraio","Marzo","Aprile","Maggio","Giugno","Luglio","Agosto","Settembre","Ottobre","Novembre","Dicembre"];
const NOMETER = /interrat|esterna|solaio|lastrico|box|cantin|posto auto|autorimess|garage|magazzin|deposito/i;

const romeDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const perLabel = (p: string) => { const [y, m] = String(p).split("-"); return (MESI[+m - 1] || "") + " " + y; };
const dayLabel = (d: string) => { if (!d) return ""; const [y, m, g] = d.split("-"); return +g + " " + MESI[+m - 1].toLowerCase() + " " + y; };
const num = (v: any) => { if (v === "" || v == null) return null; const n = parseFloat(String(v).replace(",", ".")); return isNaN(n) ? null : n; };
const n2 = (v: any) => (v == null ? "" : String(v).replace(".", ","));
const pname = (p: any) => p ? ((p.nome || p.cognome) ? `${p.nome || ""} ${p.cognome || ""}`.trim() : (p.nominativo || "Senza nome")) : "";
const unitKey = (p: any) => p.codice ? String(p.codice) : ((p.scala || "") + "-" + (p.interno || ""));
const safeId = (s: string) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_\-.~:@+]/g, "_").slice(0, 120);
const csv = (rows: any[][]) => "﻿" + rows.map((r) => r.map((v) => { v = v == null ? "" : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(";")).join("\r\n");
const b64 = (t: string) => { const bytes = new TextEncoder().encode(t); let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

async function loadAll() {
  const all: Record<string, Record<string, any>> = {};
  let from = 0;
  while (true) {
    const { data, error } = await sb.from("docs").select("col,id,data").order("col").order("id").range(from, from + 999);
    if (error) throw error;
    for (const r of data!) (all[r.col] = all[r.col] || {})[r.id] = r.data;
    if (data!.length < 1000) break;
    from += 1000;
  }
  return all;
}

function readUnits(D: any) {
  const s = D.settings?.app || {};
  const m = new Map<string, any>();
  for (const [id, p] of Object.entries<any>(D.people || {})) {
    if (p.ruolo === "amministratore" && !p.interno && !p.codice) continue;
    const k = unitKey(p);
    if (!m.has(k)) m.set(k, { key: k, scala: p.scala, piano: p.piano, interno: p.interno, dest: p.dest, cat: p.cat, people: [] });
    m.get(k).people.push([id, p]);
  }
  const metDef = (x: any) => x.dest ? !NOMETER.test(x.dest) : (x.cat ? !/^(C0?[2-7]|F)/i.test(String(x.cat).trim()) : true);
  return [...m.values()].filter((x) => { const o = (s.meters || {})[x.key]; return typeof o === "boolean" ? o : metDef(x); })
    .sort((a, b) => String(a.key).localeCompare(String(b.key), "it", { numeric: true }));
}

async function signed(u: string) {
  if (!u || !String(u).startsWith("sb:")) return "";
  const { data } = await sb.storage.from("files").createSignedUrl(String(u).slice(3), 60 * 60 * 24 * 30);
  return data?.signedUrl || "";
}

async function readingsCsv(D: any, P: string) {
  const rows: any[][] = [["Periodo","Piano","Codice unità","Condomini","Fredda precedente","Fredda attuale","Consumo fredda m3","Calda precedente","Calda attuale","Consumo calda m3","Matricola fredda","Matricola calda","Data invio","Inviata da","Anomalie","Nota","Foto fredda (link valido 30 giorni)","Foto calda (link valido 30 giorni)","Rettificata il","Motivo rettifica","Fredda inviata dal condomino","Calda inviata dal condomino"]];
  const reads = Object.values<any>(D.readings || {});
  let sent = 0;
  const us = readUnits(D);
  for (const x of us) {
    const r = (D.readings || {})["r-" + safeId(x.key) + "-" + P];
    const prev = reads.filter((q) => q.unit === x.key && q.period < P).sort((a, b) => a.period.localeCompare(b.period)).pop();
    const pc = prev ? num(prev.cold) : null, ph = prev ? num(prev.hot) : null, c = r ? num(r.cold) : null, h = r ? num(r.hot) : null;
    if (r) sent++;
    rows.push([perLabel(P), x.piano, x.key, x.people.map(([, p]: any) => pname(p)).join(", "), n2(pc), n2(c),
      c != null && pc != null ? n2(+(c - pc).toFixed(3)) : "", n2(ph), n2(h), h != null && ph != null ? n2(+(h - ph).toFixed(3)) : "",
      r ? r.coldMat || "" : "", r ? r.hotMat || "" : "",
      r ? new Date(r.ts).toLocaleString("it-IT", { timeZone: "Europe/Rome" }) : "NON INVIATA",
      r ? pname(D.people?.[r.by]) : "", r ? (r.flags || []).join(" | ") : "", r ? r.note || "" : "",
      r ? await signed(r.coldPhoto) : "", r ? await signed(r.hotPhoto) : "",
      ...(r?.rettifica ? [new Date(r.rettifica.ts).toLocaleString("it-IT", { timeZone: "Europe/Rome" }), r.rettifica.motivo || "", n2(num(r.rettifica.da?.cold)), n2(num(r.rettifica.da?.hot))] : ["", "", "", ""])]);
  }
  return { text: csv(rows), sent, total: us.length };
}

async function sendMail(C: any, to: string, subject: string, text: string, attachments: any[]) {
  if (!C.resend_key) throw new Error("Chiave email (resend_key) non configurata");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + C.resend_key, "Content-Type": "application/json" },
    body: JSON.stringify({ from: C.mail_from || "Casiraghi 600 <onboarding@resend.dev>", to: [to], subject, text, attachments }),
  });
  if (!r.ok) throw new Error("Invio email non riuscito: " + r.status + " " + (await r.text()).slice(0, 200));
}

async function put(col: string, id: string, data: any) {
  const { error } = await sb.from("docs").upsert({ col, id, data }, { onConflict: "col,id" });
  if (error) throw error;
}
const log = (action: string, detail: string) =>
  put("adminlog", "l-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8), { ts: new Date().toISOString(), by: "p-amministrazione", action, detail: detail.slice(0, 500) });

async function doSendReadings(C: any, D: any, S: any, auto: boolean) {
  const P = S.period;
  const { text, sent, total } = await readingsCsv(D, P);
  const to = S.email || DEFAULT_EMAIL;
  const name = S.name || "Casiraghi 600";
  await sendMail(C, to, `Autoletture acqua ${name} - ${perLabel(P)}`,
    `In allegato il file delle autoletture dell'acqua di ${perLabel(P)}.\nLetture ricevute: ${sent} su ${total}.\nPeriodo di raccolta: ${dayLabel(S.start) || "-"} - ${dayLabel(S.end) || "-"}.\n\n${auto ? "Email inviata automaticamente alla chiusura della raccolta." : "Email inviata dall'amministratore dall'app."}\nApp del condominio ${name}`,
    [{ filename: `autoletture-${P}.csv`, content: b64(text) }]);
  const now = new Date().toISOString();
  await put("settings", "app", { ...S, autoSentFor: P, sentAt: now, sentFor: P });
  await log("Invio file letture", `File letture ${perLabel(P)} inviato ${auto ? "automaticamente " : ""}a ${to} (${sent}/${total})`);
  return `letture inviate a ${to}`;
}

// il giorno di apertura della raccolta (o entro due giorni, se il lavoro è saltato) pubblica l'avviso in bacheca: parte anche la notifica
async function doOpenNotice(D: any, S: any, today: string) {
  if (!S.period || !S.start || S.autoNotice === false || S.noticeFor === S.period) return "";
  const days = Math.round((Date.parse(today) - Date.parse(S.start)) / 864e5);
  if (days < 0 || days > 2 || (S.end && today > S.end)) return "";
  const id = "n-raccolta-" + S.period;
  S.noticeFor = S.period;
  await put("settings", "app", { ...S });
  if (D.notices?.[id]) return "";
  await put("notices", id, {
    title: `Autoletture acqua di ${perLabel(S.period)}`, cat: "scadenza", pin: false, ack: false, att: [],
    body: `È aperta la raccolta delle autoletture dell'acqua${S.end ? `: c'è tempo fino al ${dayLabel(S.end)} compreso` : ""}.\nInviate la lettura dalla sezione Letture, con le foto dei contatori di acqua fredda e calda. Basta un invio per unità.`,
    author: "p-amministrazione", ts: new Date().toISOString(),
  });
  await log("Avviso apertura raccolta", `Pubblicato in bacheca l'avviso per ${perLabel(S.period)}`);
  return "avviso di apertura pubblicato";
}

async function doReminders(D: any, S: any, today: string) {
  if (!S.end || (S.start && today < S.start) || today > S.end || S.autoRemind === false) return "";
  const dl = Math.round((Date.parse(S.end) - Date.parse(today)) / 864e5);
  const stage = dl <= 1 ? "1" : dl <= 3 ? "3" : null;
  if (!stage) return "";
  const done = (S.reminded && S.reminded[S.period]) || [];
  if (done.includes(stage)) return "";
  await put("settings", "app", { ...S, reminded: { ...(S.reminded || {}), [S.period]: [...done, stage] } });
  let n = 0;
  for (const x of readUnits(D)) {
    if ((D.readings || {})["r-" + safeId(x.key) + "-" + S.period]) continue;
    for (const [pid] of x.people) {
      if (pid === "p-amministrazione") continue;
      const ch = "dm~" + ["p-amministrazione", pid].sort().join("~");
      await put("messages", "m-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8), {
        ch, from: "p-amministrazione", att: [], ts: new Date().toISOString(),
        text: `Promemoria automatico: ${stage === "1" ? "domani" : "tra " + dl + " giorni"} si chiude la raccolta delle autoletture dell'acqua (${dayLabel(S.end)}). Inviala dalla sezione Letture con le foto dei contatori.`,
      });
      n++;
    }
  }
  S.reminded = { ...(S.reminded || {}), [S.period]: [...done, stage] };
  return `promemoria a ${n} condomini`;
}

// dal backup restano fuori i messaggi privati (sono solo per mittente e destinatario) e i codici personali di accesso
function backupData(D: any) {
  const messages = Object.fromEntries(Object.entries<any>(D.messages || {}).filter(([, m]) => m.ch === "generale"));
  const pdata = Object.fromEntries(Object.entries<any>(D.pdata || {}).map(([id, p]) => { const { code: _code, ...rest } = p; return [id, rest]; }));
  return { ...D, messages, pdata };
}

async function doBackup(C: any, D: any, S: any) {
  const stamp = romeDay();
  const json = JSON.stringify({ creato: new Date().toISOString(), condominio: S.name || "Casiraghi 600", dati: backupData(D) }, null, 1);
  const rows: any[][] = [["Codice","Piano","Cognome","Nome","Titolo","Ruolo","Cellulare","Telefono","Email","PEC","Millesimi"]];
  for (const [id, p] of Object.entries<any>(D.people || {})) {
    const c = (D.pdata || {})[id] || {};
    rows.push([p.codice, p.piano, p.cognome, p.nome, c.titoloCompleto || p.titolo, p.ruolo, c.cell, c.tel, c.email, c.pec, c.mill]);
  }
  const to = S.adminEmail || DEFAULT_EMAIL;
  await sendMail(C, to, `Backup app ${S.name || "Casiraghi 600"} - ${dayLabel(stamp)}`,
    `In allegato il backup completo dell'archivio dell'app (dati in formato JSON) e l'anagrafica in CSV.\nNon comprende i messaggi privati tra condomini e i codici personali di accesso.\nLe foto e gli allegati non sono compresi: scaricali dall'app, in Archivio > File caricati.\nConserva questa email in un posto sicuro: contiene dati personali dei condomini.`,
    [{ filename: `backup-casiraghi600-${stamp}.json`, content: b64(json) }, { filename: `anagrafica-${stamp}.csv`, content: b64(csv(rows)) }]);
  await put("settings", "app", { ...S, lastBackup: new Date().toISOString() });
  S.lastBackup = new Date().toISOString();
  await log("Backup", "Backup inviato a " + to);
  return "backup inviato a " + to;
}

Deno.serve(async (req) => {
  const { data: cfgRows } = await sb.from("app_config").select("key,value");
  const C: Record<string, string> = Object.fromEntries((cfgRows || []).map((r: any) => [r.key, r.value]));
  if (!C.notify_secret || req.headers.get("x-notify-secret") !== C.notify_secret) return new Response("non autorizzato", { status: 401 });
  const { action = "daily" } = await req.json().catch(() => ({}));
  const out: string[] = [];
  try {
    const D = await loadAll();
    const S = { ...(D.settings?.app || {}) };
    const today = romeDay();
    if (action === "send_readings") out.push(await doSendReadings(C, D, S, false));
    if (action === "backup") out.push(await doBackup(C, D, S));
    if (action === "daily") {
      if (S.period && S.end && today > S.end && S.autoSentFor !== S.period && S.autoSend !== false) {
        out.push(await doSendReadings(C, D, S, true));
        Object.assign(S, (await loadAll()).settings?.app || {});
      }
      const o = await doOpenNotice(D, S, today);
      if (o) out.push(o);
      const r = await doReminders(D, S, today);
      if (r) out.push(r);
      const last = S.lastBackup ? Date.parse(S.lastBackup) : 0;
      const isMonday = new Date(today + "T12:00:00Z").getUTCDay() === 1;
      if ((isMonday && Date.now() - last > 3 * 864e5) || Date.now() - last > 8 * 864e5) {
        Object.assign(S, (await loadAll()).settings?.app || {});
        out.push(await doBackup(C, D, S));
      }
    }
    return new Response(JSON.stringify({ ok: true, out }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    await log("Errore lavori automatici", String((e as any)?.message || e)).catch(() => {});
    return new Response(JSON.stringify({ ok: false, error: String((e as any)?.message || e), out }), { status: 500 });
  }
});
