# App condominio Casiraghi 600

App da telefono (PWA) per il condominio di Viale Fratelli Casiraghi 600: bacheca avvisi con conferma di lettura,
chat generale e messaggi privati con allegati, autoletture dell'acqua fredda e calda con foto e matricola,
guasti, documenti, prenotazione spazi, numeri utili, anagrafica, archivio e privacy.

- Indirizzo dell'app: https://casiraghi600.studioingegneriabruno.it
- Dati: Supabase, server nell'Unione Europea (Francoforte). Ogni condomino vede solo ciò che gli spetta:
  le regole sono nel database (`supabase/schema.sql`), non solo nell'app.
- Pubblicazione: GitHub Pages. Ogni modifica salvata su GitHub arriva sui telefoni in pochi minuti.

## Come si entra
- **Condomini**: link personale ricevuto su WhatsApp (Anagrafica › Invita su WhatsApp). Nessuna password.
  "Rigenera codice" annulla il link e scollega i telefoni che lo avevano usato.
- **Amministratore**: "Sono l'amministratore" con email e password. Le email abilitate sono nella tabella
  `app_config` (chiave `admin_emails`).

## File
| File | A cosa serve |
|---|---|
| `index.html` | l'app |
| `js/backend.js` | collegamento a Supabase (dati in tempo reale, foto, accesso) |
| `js/config.js` | indirizzo e chiave pubblica del progetto Supabase |
| `js/supabase.js` | libreria ufficiale Supabase (v2.120.0) |
| `sw.js`, `manifest.webmanifest`, `icons/` | installazione sul telefono e aggiornamenti automatici |
| `supabase/schema.sql` | tabelle, permessi e spazio file: si esegue una volta nel SQL Editor di Supabase |
| `supabase/push.sql` | notifiche sul telefono (le chiavi segrete si inseriscono a parte, mai qui) |
| `supabase/functions/notify/` | funzione Supabase che invia le notifiche (verifica JWT disattivata, protetta da `notify_secret`) |
| `supabase/rettifica.sql` | aggiornamento 3.6.0 per un database già attivo: una lettura rettificata la modifica solo l'amministratore |
| `supabase/aggiornamento-3.7.0.sql` | aggiornamento 3.7.0 per un database già attivo |
| `supabase/jobs.sql` | lavoro automatico di ogni mattina (pg_cron) |
| `supabase/functions/jobs/` | funzione Supabase per email del file letture, promemoria e backup settimanale (email con Resend, chiave `resend_key` in `app_config`) |

## Impostazioni Supabase necessarie
1. Progetto nella regione **Central EU (Frankfurt)**.
2. SQL Editor: eseguire `supabase/schema.sql`.
3. Authentication › Sign In / Providers: attivare **Allow anonymous sign-ins** (serve ai link personali).
4. Authentication › URL Configuration: Site URL = `https://casiraghi600.studioingegneriabruno.it`.
5. Copiare Project URL e chiave publishable in `js/config.js`.

## Dominio
Nel pannello DNS di studioingegneriabruno.it: record **CNAME** `casiraghi600` → `<utente-github>.github.io`.

Non caricare mai in questo archivio l'anagrafica reale o altri dati personali.

## Versioni
- 3.7.0 — eliminazione di un condomino, modifica degli avvisi, letture mancanti inserite dall'amministratore, copia ZIP di foto e documenti, avviso automatico all'apertura della raccolta, notifica dei nuovi guasti ad amministratore e consiglieri, consiglieri su numeri utili e spazi comuni, allegati dei messaggi privati protetti nel database, backup senza messaggi privati e codici, rettifiche nel file letture inviato via email. Richiede `supabase/aggiornamento-3.7.0.sql` e la ripubblicazione delle funzioni `jobs` e `notify`.
- 3.6.0 — rettifica delle letture da parte dell'amministratore, con motivo, valori originali conservati e avviso al condomino (regola del database in `supabase/rettifica.sql`).
- 3.5.0 — guasti: pulsante "Invia all'amministratore" (email all'amministratore di condominio) e copia a lui nelle segnalazioni ai fornitori; email impostabile solo dall'amministratore dell'app.
- 3.4.0 — sondaggi consultivi, storico consumi con grafico e avviso anomalie, stato inviti in Anagrafica, invio automatico del file letture a fine raccolta, promemoria solo a chi manca, backup settimanale via email.
- 3.3.0 — pulsante Modifica su ogni condomino e Nuovo condomino.
- 3.2.1 — data dei documenti e ordine cronologico.
- 3.2.0 — rinomina allegati dei documenti.
- 3.1.2 — l'app si aggiorna da sola anche sul telefono.
- 3.1.1 — percentuale di comproprietà visibile solo all'amministratore.
- 3.1.0 — notifiche sul telefono per nuovi messaggi, documenti e avvisi in bacheca.
- 3.0.3 — l'amministratore che è anche condomino invia le letture della sua unità (Impostazioni › La tua unità).
- 3.0.2 — su iPhone l'icona della schermata Home entra da sola con il codice personale.
- 3.0.1 — se il link non riesce, il codice è già scritto nel riquadro di accesso.
