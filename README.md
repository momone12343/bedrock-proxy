# Proxy Bedrock + Freepi (Vercel)

Proxy serverless **OpenAI Chat Completions compatibile** per **Janitor AI** e **SillyTavern**.
Parla con:

- **Amazon Bedrock Mantle** (`bedrock-mantle.<regione>.api.aws`, Chat Completions e Responses API) e **bedrock-runtime** (Kimi K3);
- **Freepi Inference API** (`https://inference.freepi.ai/v1/chat/completions`).

Il client vede un solo endpoint `/api` in formato Chat Completions. Il provider viene scelto dal nome del modello: nessun prefisso obbligatorio per Freepi.

## File

| File | Cosa è |
| --- | --- |
| `api/index.js` | Il proxy (unica funzione Vercel). |
| `vercel.json` | `maxDuration: 300` per `api/index.js` (senza questo, l'export `config` nel file non viene letto dalle funzioni Node "pure" e il timeout resta quello di default) + rewrite di tutte le richieste verso `/api/index.js`, così funzionano sia `https://<progetto>.vercel.app` sia `/api`, `/v1/...`, ecc. |
| `package.json` | Solo metadati/script (`node >= 20`, nessuna dipendenza npm). |
| `tests/proxy.test.js` | Test end-to-end con upstream simulato (`npm test`). |
| `README.md` | Questo file. |

## Deploy su Vercel

1. Metti la cartella su un repository (o usa `vercel` CLI) con questa struttura:

   ```
   api/index.js
   vercel.json
   package.json
   ```

2. Importa il progetto su Vercel. La funzione è raggiungibile su `https://<progetto>.vercel.app/api`.
3. Imposta le variabili d'ambiente (Project > Settings > Environment Variables) — vedi sotto.
4. Se cambi il file, rifai il deploy. Controlla nel dashboard che la funzione `api/index.js` abbia davvero `maxDuration` 300s (piani/configurazioni con cap più bassi possono ridurlo o rifiutarlo: in quel caso abbassalo nel `vercel.json`).

Nessuna dipendenza npm: usa `fetch`, `Response`, `ReadableStream`, `AbortController` nativi di Node 20+.

## Configurazione (variabili d'ambiente)

Tutte opzionali.

| Variabile | Default | Significato |
| --- | --- | --- |
| `FREEPI_API_KEY` | — | Chiave Freepi. **Consigliata**: se impostata, il proxy usa questa per i modelli Freepi e ignora l'API key mandata dal client. |
| `BEDROCK_API_KEY` | — | Chiave Bedrock. Se impostata, il proxy la usa per Bedrock al posto di quella del client. |
| `FREEPI_BASE_URL` | `https://inference.freepi.ai/v1` | Base URL Freepi (cambiala solo se Freepi cambia dominio). |
| `FREEPI_MIN_TOKENS` | `32768` | `max_tokens` minimo forzato per Freepi quando il reasoning è attivo (tetto output lato server). |
| `BEDROCK_RUNTIME_REGION` | `us-east-1` | Regione per `bedrock-runtime` (Kimi K3). |
| `KIMI_K3_PROFILE` | `global` | Profilo di inferenza Kimi K3 (`global` o `us`). |
| `KIMI_K3_MIN_TOKENS` | `32768` | `max_completion_tokens` minimo per Kimi K3. |
| `PROXY_ACCESS_KEY` | — | Se impostata, richiede l'header `x-proxy-key` su POST e `?key=...` sulla pagina di log. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (oppure `KV_REST_API_URL` / `KV_REST_API_TOKEN`) | — | Se presenti, il log viene salvato anche su Redis/Upstash (condiviso tra istanze). |

Se imposti sia `FREEPI_API_KEY` sia `BEDROCK_API_KEY`, nel client puoi mettere una API key qualsiasi: verrà ignorata lato server.

## Uso in Janitor AI / SillyTavern

- **Base URL / Endpoint**: `https://<progetto>.vercel.app/api`
- **API key**: `FREEPI_API_KEY` se l'hai impostata su Vercel, altrimenti la tua chiave Freepi; per Bedrock, `BEDROCK_API_KEY` se impostata, altrimenti la tua chiave Bedrock.
- **Model**: nel campo modello scrivi il nome **come su Freepi**, senza prefissi:

  ```
  deepseek-v4.1-flash
  ```

  Sono accettati anche `/model deepseek-v4.1-flash` (nel caso l'app lasci passare il comando così com'è) e `/model (deepseek-v4.1-flash)`.

### Routing del modello

- Nome **senza** prefisso vendor Bedrock noto → **Freepi** (es. `deepseek-v4.1-flash`).
- Nome con prefisso vendor Bedrock noto e un punto (`openai.`, `xai.`, `google.`, `moonshotai.`, `deepseek.`, `anthropic.`, `meta.`, ...) → **Bedrock**.
- Prefisso esplicito: `freepi/<id>` oppure `bedrock/<id>` per forzare.

Attenzione: un futuro modello Freepi il cui id inizi con un vendor Bedrock noto (es. `zai.glm-...` o `deepseek.something`) verrebbe instradato su Bedrock; in quel caso scrivi `freepi/<id>`.

Esempi:

| Model | Provider | Note |
| --- | --- | --- |
| `deepseek-v4.1-flash` | Freepi | `reasoning_effort: "max"`, `max_tokens` minimo 32768 |
| `freepi/deepseek-v4.1-flash` | Freepi (forzato) | come sopra |
| `bedrock/deepseek-v4.1-flash` | Bedrock Mantle | `reasoning_effort: "high"`, `max_tokens` minimo 100000 |
| `openai.gpt-5.4` / `openai.gpt-5.5` | Bedrock, Responses API | regione `us-east-2`, `reasoning.effort: "high"`, `max_output_tokens` 100000 |
| `openai.gpt-5.6-*` | Bedrock, Responses API | |
| `google.gemma-4-31b` / `-e2b` / `-26b-a4b` | Bedrock, Responses API | |
| `moonshotai.kimi-k3` | bedrock-runtime | profilo `global.moonshotai.kimi-k3`, `reasoning_effort: "max"`, `max_completion_tokens` 32768 |
| `xai.grok-4.3` / `xai.grok-4.6` | Bedrock, `us-west-2` | path `/openai/v1/chat/completions` |
| `openai.gpt-oss-120b` | Bedrock, Chat Completions | |

Per i modelli Bedrock non in lista il proxy **corregge da solo** (fino a 4 tentativi) regione, prefisso `/openai/` e passaggio alla Responses API, poi ricorda la route per le chiamate successive (cache in memoria, si azzera al riavvio dell'istanza). Le liste aggiornabili sono in `api/index.js`: `RESPONSES_API_MODELS`, `OPENAI_PREFIX_MODELS`, `MODEL_REGION_HINTS`.

### Reasoning

- **Freepi**: tutti i modelli ricevono `reasoning_effort: "max"`; `deepseek-v4.1-flash` ha l'override dedicato con `reasoning_effort: "max"` e `max_tokens` minimo 32768. Se l'API rifiutasse il parametro (400/422), il proxy prova automaticamente `high` e poi la richiesta originale senza reasoning (con il `max_tokens` del client), invece di far fallire la chat.
- **Bedrock Mantle**: `reasoning_effort: "high"` (massimo dello schema Mantle), `max_tokens` minimo 100000.
- **Kimi K3**: `reasoning_effort: "max"`, `max_completion_tokens` minimo 32768.
- Il retry "senza reasoning" scatta solo su 400/422 (o 5xx che citano esplicitamente reasoning/thinking/effort), mai su 401/429/500 generici.
- I messaggi con ruolo `developer` vengono convertiti in `system` per Freepi (e per la Responses API).

## Endpoint

| Metodo | Percorso | Risposta |
| --- | --- | --- |
| `POST` | `/api` | Proxy Chat Completions (con o senza `stream: true`). |
| `GET` | `/api` | `Proxy Vercel Attivo!` (health check). |
| `GET` | `/api?log` | Pagina HTML con le ultime chiamate (provider, modello, reasoning rilevato, anteprima, errori, note). |
| `GET` | `/api?log=json` | Lo stesso log in JSON. |
| `OPTIONS` | `/api` | Preflight CORS. |

Con `PROXY_ACCESS_KEY` impostata: POST richiede `x-proxy-key: <chiave>`; la pagina di log richiede `?key=<chiave>`.

L'header `x-proxy-key` e gli altri header sensibili/di proxy (`cookie`, `origin`, `referer`, `x-forwarded-*`, ...) non vengono inoltrati a Bedrock; verso Freepi si mandano solo `content-type`, `accept` e `authorization`.

## Freepi: avvisi importanti

- Al momento della verifica, la documentazione Freepi segnalava la **dismissione dell'API di inferenza standalone** (sunset imminente, rate limit più stretti), con alternative la CLI `npx free-pi-cli@latest` e Freepi Desktop. Se l'API viene ritirata, il proxy smetterà di funzionare per i modelli Freepi: verifica lo stato su Freepi.
- L'API richiede un **consenso esplicito al primo turno** (va risposto `I agree`). Il proxy **non** invia quel consenso al posto tuo: fallo una volta con una chiamata diretta o dalla CLI, altrimenti le risposte Freepi resteranno bloccate in attesa di conferma.
- `FREEPI_API_KEY` va trattata come segreta: mettila solo su Vercel.

## Cosa è stato corretto rispetto alla versione originale

1. **Timeout reale**: `module.exports.config = { maxDuration: 300 }` non viene letto dalle funzioni Node pure su Vercel → aggiunto `vercel.json`; il vecchio file tagliava le risposte lunghe al default.
2. **Disconnessione client**: ascoltava `req` `close` (che in Node 16+ scatta appena letto il body) e cancellava la chiamata all'istante; ora ascolta `res` `close` con `writableEnded === false` e annulla davvero lo stream upstream.
3. **Timeout di inattività**: prima il timer veniva cancellato all'arrivo degli header; ora ogni read ha un timeout che si azzera a ogni chunk, e anche i body non-stream sono letti con timeout (incluse le risposte Responses).
4. **Errore a metà stream**: prima il catch provava a fare `res.status().json()` dopo header 200 già inviati (`ERR_HTTP_HEADERS_SENT`); ora chiusura pulita con evento SSE `error` + `[DONE]`.
5. **Retry senza reasoning**: prima scattava su qualunque errore (anche 401/429); ora solo su 400/422 o 5xx che citano il reasoning.
6. **Header**: rimossi cookie, `x-proxy-key`, `origin`/`referer`, `x-forwarded-*`; `accept-encoding: identity`; le chiavi lato server non trapelano al client.
7. **Auto-correzione routing**: itera fino a 4 tentativi (regione + prefisso + Responses insieme), non una sola dimensione; cache di route/protocollo.
8. **Rilevamento Responses**: riconosce anche `'max_tokens' is not supported with this model` (Gemma 4 e simili).
9. **Traduzione Responses più robusta**: content multimodale (`text`→`input_text`/`output_text`, `image_url`→`input_image`), usage Chat, `finish_reason: "length"` quando lo stato è `incomplete`, reasoning da summary/content/text, fallback sul testo finale in `response.completed` se mancano i delta.
10. **Streaming**: backpressure su `res.write`, log finale una sola volta, chiusura pulita del reader.
11. **Body**: gestiti Buffer, JSON non valido (400), body non oggetto (400), `model` mancante/vuoto (400).
12. **Risposte**: `max_completion_tokens` gestito per Bedrock Mantle (rinominato in `max_tokens`, poi `max_output_tokens` per Responses), `temperature`/`top_p` rimossi per i modelli reasoning-only quando il reasoning è attivo.
13. **Log**: mostra provider (Bedrock/Freepi), override usato, downgrade del reasoning, note di disconnessione/errore, diagnostica.
14. **Freepi**: routing dal nome modello, `/model`, prefissi `freepi/`/`bedrock/`, reasoning `max` (con `deepseek-v4.1-flash` e minimo token), fallback a gradini, chiave da env o client, header minimi.

## Limiti noti

- La traduzione Responses non gestisce `tools`/`tool_calls` (vengono ignorati gli item con `tool_call_id`; per i modelli Responses sono passati solo ruolo e contenuto). Per RP testuale non è necessario.
- La pagina `?log` senza Redis mostra solo le chiamate viste dall'istanza calda corrente; la persistenza tra istanze richiede Upstash/Redis.
- Le liste di modelli Bedrock sono cablate nel file e vanno aggiornate quando AWS ne aggiunge di nuovi con comportamenti diversi (fuori dalla lista, l'auto-correzione copre i casi più comuni).
- La cache di routing/protocollo è in memoria, non condivisa tra istanze.

## Test in locale

```powershell
node --check api/index.js
node tests/proxy.test.js
```

I test avviano un server HTTP locale con uno shim minimale di `req.body`/`req.query`/`res.status`/`res.json` (come su Vercel) e simulano l'upstream, senza chiamate di rete reali. Coprono: routing Freepi/Bedrock, `/model`, reasoning max e fallback, streaming pass-through e traduzione Responses, auto-correzione regione/prefisso/Responses, Kimi K3, errori a metà stream, disconnessione client, body non validi e `PROXY_ACCESS_KEY`.

## Nota sul file `api/index.js`

In cima al file ci sono i commenti numerati (1–19) con il dettaglio di ogni correzione e scelta, e in particolare la sezione 17-19 sull'aggiunta Freepi e sulla revisione.
