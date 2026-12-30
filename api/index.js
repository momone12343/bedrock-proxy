// ============================================================================
// Proxy Vercel per Amazon Bedrock (bedrock-mantle / bedrock-runtime) + Freepi
// Inference API -> Janitor AI / SillyTavern (formato OpenAI Chat Completions)
// ============================================================================
//
// COSA CAMBIA RISPETTO ALLA VERSIONE PRECEDENTE
//
// 1) Il bug principale: il codice iniettava sempre
//        body.thinking = { type: "enabled", budget_tokens: 4096 }
//    che è la sintassi nativa dell'Anthropic Messages API. bedrock-mantle qui
//    espone l'OpenAI Chat Completions API, e AWS documenta un solo campo
//    universale per il reasoning su QUESTO endpoint, per QUALSIASI modello
//    Mantle: "reasoning_effort" (stringa: "low" | "medium" | "high").
//    Mandare un campo "thinking" non riconosciuto a un modello non-Claude,
//    su un endpoint che valida lo schema OpenAI, è quasi certamente quello
//    che causava il blocco cambiando modello.
//
// 2) reasoning_effort viene iniettato in modo dinamico (per ogni modello,
//    tranne una piccola lista di esclusione dove non avrebbe senso), invece
//    di un oggetto fisso identico per tutti.
//
// 3) RETRY AUTOMATICO: se Bedrock rifiuta comunque la richiesta con i
//    parametri di reasoning attivi, il proxy ritenta UNA volta senza quei
//    parametri, invece di far fallire la chat. Questo è quello che ti rende
//    "a prova di modello nuovo": non serve aggiornare il codice ogni volta
//    che AWS aggiunge/cambia un modello (è già successo con GLM, Kimi,
//    MiniMax solo nella tua lista).
//
// 4) max_tokens minimo alzato quando il reasoning è attivo: col budget di
//    ragionamento che consuma token, un max_tokens troppo basso può far
//    uscire la risposta visibile vuota o troncata.
//
// 5) La vecchia iniezione nel system prompt ("ragiona step-by-step") è
//    disattivata di default: su un modello senza canale di reasoning
//    separato, quel testo può comparire dentro la risposta in-character e
//    rompere l'immersione nel roleplay. Resta disponibile dietro un flag.
//
// 6) Aggiunte: timeout con AbortController, maxDuration più alto (il
//    reasoning richiede più tempo), iniezione opzionale della API key lato
//    server, protezione opzionale anti-abuso, chiusura pulita dello stream
//    se il client si disconnette.
//
// 7) FIX 500 in produzione: il file usava sintassi ESM (`export` /
//    `export default`) ma Vercel/Node lo caricava come CommonJS
//    ("SyntaxError: Unexpected token 'export'") perché manca "type":
//    "module" nel package.json più vicino. Convertito tutto a CommonJS
//    (module.exports): funziona subito, senza toccare altri file.
//
// 8) reasoning_effort è già al massimo dello schema Bedrock Mantle ("high"
//    — i valori validi sono solo none/low/medium/high, "illimitato" non
//    esiste). Alzati invece i due limiti pratici che possono tagliare
//    corto un ragionamento lungo: maxDuration/timeout (60s -> 300s, il
//    tetto del piano Hobby; dimmi se sei su Pro/Enterprise e si può salire
//    a 800s o 1800s) e la soglia minima di max_tokens riservata quando il
//    reasoning è attivo (2048 -> 100.000, su richiesta: è un tetto di
//    margine, il modello non è obbligato a usarlo tutto).
//
// 9) URL Mantle dinamico: alcuni modelli (xai.grok-4.3 e altri, vedi
//    OPENAI_PREFIX_MODELS) vogliono il path "/openai/v1/..." invece del
//    normale "/v1/...", e non è deducibile dal nome del modello. Il proxy
//    sceglie da solo il path giusto per la lista nota; se un modello nuovo
//    (non ancora in lista) viene chiamato sul path sbagliato, si
//    auto-corregge al primo tentativo e se lo ricorda per le richieste
//    successive — nessuna modifica manuale.
//
// 10) Errore reale visto in produzione con xai.grok-4.3: "isn't supported
//     on this route". Causa diversa dal prefisso: questo modello (per ora)
//     è disponibile SOLO sulla regione us-west-2, non sulla regione di
//     default us-east-1. Aggiunta una mappa di hint regione per modello
//     (MODEL_REGION_HINTS) più un fallback automatico su us-west-2 per
//     modelli nuovi non ancora mappati, con la stessa logica di
//     auto-correzione e cache del punto 9.
//
// 11) LOG DELLE CHIAMATE: ogni richiesta che arriva viene ora registrata
//     (modello, URL/regione/prefisso usati, se il reasoning era
//     compatibile o è stato rifiutato, se la risposta contiene davvero
//     contenuto di reasoning e una sua anteprima). Consultabile aprendo
//     l'URL del proxy nel browser con "?log" (tabella) o "?log=json" (dati
//     grezzi). È un log IN MEMORIA: si azzera quando l'istanza serverless
//     si riavvia (succede spesso, Vercel non garantisce un'istanza fissa),
//     quindi va bene per un controllo al volo ma non come storico
//     permanente. Ogni voce viene anche stampata con console.log, quindi
//     resta visibile pure nei Runtime Logs di Vercel (dashboard o
//     `vercel logs`) per la finestra di retention del tuo piano.
//
// 12) Errore reale con openai.gpt-5.6-sol: "does not support the
//     '/v1/chat/completions' API". Causa diversa dai punti 9/10: qui NON
//     è un problema di prefisso o di regione. Tutta la famiglia OpenAI
//     "frontier" da GPT-5.4 in su (gpt-5.4, gpt-5.5, gpt-5.6-sol/terra/
//     luna) su Bedrock Mantle non parla affatto Chat Completions, solo la
//     Responses API (path /openai/v1/responses, formato diverso: "messages"
//     diventa "input", "reasoning_effort" diventa un oggetto
//     {reasoning:{effort:...}}, la risposta usa "output" invece di
//     "choices"). gpt-5.4 e gpt-5.5 erano già in OPENAI_PREFIX_MODELS ma
//     quella era la correzione sbagliata: il prefisso da solo non basta,
//     serve tradurre il protocollo. Rimossi da lì, spostati in
//     RESPONSES_API_MODELS.
//
//     Aggiunta una traduzione completa Chat Completions <-> Responses API
//     (toResponsesRequestBody / toChatCompletionsResponse /
//     createChatCompletionsSSEStream): il resto del proxy — e Janitor/
//     SillyTavern dall'altra parte — continuano a vedere solo Chat
//     Completions, la conversione avviene solo per questi modelli
//     specifici, in entrambe le direzioni e anche in streaming. Come per
//     prefisso/regione, se un modello NUOVO non ancora in lista
//     restituisce lo stesso errore, il proxy prova da solo la Responses
//     API e se funziona se lo ricorda per le chiamate successive.
//
//     ATTENZIONE: a differenza del resto del file (verificato in
//     produzione), questa parte non è ancora stata testata contro
//     l'endpoint reale — non ho un modo per farlo da qui. La forma degli
//     eventi di streaming della Responses API è meno documentata di
//     quella Chat Completions, quindi è il pezzo più probabile da dover
//     aggiustare se vedi ancora errori proprio su gpt-5.6-sol dopo il
//     deploy. Il log (?log) mostra region/url/modalità usati per ogni
//     chiamata: è il primo posto da guardare per capire cosa succede.
//
// 13) Stesso problema del punto 12, scoperto su google.gemma-4-31b: errore
//     "'max_tokens' is not supported with this model" con Chat
//     Completions. La documentazione AWS per Gemma 4 conferma che su
//     Mantle il reasoning si abilita "tramite il parametro reasoning
//     della Responses API" — stesso principio di GPT-5.4+, sintomo
//     diverso (qui non rifiuta l'endpoint, rifiuta il parametro). Spostati
//     tutti e tre i Gemma 4 (E2B, 31B, 26B-A4B) da OPENAI_PREFIX_MODELS a
//     RESPONSES_API_MODELS: usano la stessa traduzione già scritta per
//     GPT-5.6, nessun codice nuovo.
//
// 14) DIAGNOSTICA REASONING: su google.gemma-4-31b il reasoning risultava
//     sempre "no" nel log anche con reasoning_effort al massimo e messaggi
//     tutt'altro che banali (contesto Janitor pieno di personaggio/mondo).
//     Non potendo verificare contro l'endpoint reale la forma esatta con
//     cui Gemma restituisce il reasoning sulla Responses API, invece di
//     tirare a indovinare una seconda volta ho aggiunto una diagnostica
//     leggera: quando reasoningDetected risulta false, il log include
//     anche debugInfo — SOLO i nomi dei tipi di item/evento e i nomi dei
//     campi (mai il contenuto delle chat, resta privato) — sia per le
//     risposte normali (describeItems) sia per lo streaming
//     (seenEventTypes dentro createChatCompletionsSSEStream). Visibile in
//     "?log=json". Se ricompare "no" con reasoning_effort alto su un
//     messaggio complesso, guarda debugInfo: dirà se il modello manda il
//     reasoning con un nome di campo diverso da quello che riconosciamo,
//     cosa che a quel punto si sistema con certezza invece che a tentativi.
//
// 15) Stesso problema del punto 10, scoperto su xai.grok-4.6: la console
//     AWS lo mostra disponibile solo su Oregon, e infatti il model card
//     ufficiale conferma "https://bedrock-mantle.us-west-2.api.aws/openai/v1"
//     — stessa combinazione di grok-4.3 (prefisso /openai/ + regione
//     us-west-2), non solo la regione. Il motivo per cui l'auto-correzione
//     da sola non bastava: corregge UNA dimensione alla volta (prima
//     regione, poi prefisso), quindi se servono entrambe insieme il
//     secondo tentativo fallisce comunque sul prefisso mancante. Aggiunto
//     alle liste note (MODEL_REGION_HINTS + OPENAI_PREFIX_MODELS) così
//     parte corretto al primo tentativo, come grok-4.3. Resta su Chat
//     Completions normale (confermato che funziona), non serve la
//     traduzione Responses API dei punti 12-13.
//
// 16) moonshotai.kimi-k3 (GA su Bedrock dal 18 set 2026): NON è su
//     bedrock-mantle (404 "model does not exist", confermato dal model card
//     AWS: endpoint supportato = solo bedrock-runtime). Va chiamato su
//         https://bedrock-runtime.<regione>.amazonaws.com/openai/v1/chat/completions
//     e l'id "moonshotai.kimi-k3" da solo non è invocabile on-demand: serve
//     un inference profile, "global.moonshotai.kimi-k3" (qualsiasi regione
//     commerciale) o "us.moonshotai.kimi-k3" (solo regioni US). Il proxy
//     riscrive da solo l'id che manda Janitor (default: global., cambiabile
//     con KIMI_K3_PROFILE=us) e usa l'endpoint runtime, saltando tutta la
//     logica Mantle (regione/prefisso/Responses). Reasoning: su K3 il
//     default è già "max" (sopra il nostro "high"); lo invio comunque
//     esplicitamente come reasoning_effort: "max" per bloccarlo lì. Chat Completions su runtime è stato
//     verificato con "max_completion_tokens", quindi rinomino max_tokens.
//     La soglia minima di token è più bassa di 100.000 perché il limite di
//     output di K3 su Bedrock non è documentato (vedi KIMI_K3_MIN_TOKENS).
//
// 17) AGGIUNTA FREEPI: il proxy parla anche con la Freepi Inference API
//     (base https://inference.freepi.ai/v1, compatibile OpenAI Chat
//     Completions). In Janitor/SillyTavern scrivi il modello ESATTAMENTE
//     come su Freepi, es. "deepseek-v4.1-flash": nessun prefisso speciale.
//     Regola di routing: un id con prefisso vendor Bedrock noto
//     ("openai.gpt-5.4", "xai.grok-4.6", "google.gemma-4-31b", ...) va su
//     Bedrock; qualsiasi altro nome va su Freepi. Per forzare:
//     "freepi/<id>" oppure "bedrock/<id>". Vengono accettati anche
//     "/model <id>" e "/modello <id>" (se l'app lascia passare il comando
//     così com'è). La chiave Freepi si mette in FREEPI_API_KEY su Vercel;
//     in mancanza, si usa l'API key che il client manda nel campo
//     Authorization (come già succede per Bedrock).
//
// 18) deepseek-v4.1-flash: la pagina modello di Freepi conferma che supporta
//     il reasoning con effort regolabile. Il CLI ufficiale Freepi, però, usa
//     i livelli di thinking di pi e lascia disponibili solo quelli base per i
//     modelli Freepi (nessun thinkingLevelMap): "max" e "xhigh" NON sono
//     livelli validi lì, il massimo effettivo è reasoning_effort: "high"
//     (il default del CLI è "medium"). Prima mandavamo "max": Freepi
//     rispondeva 200 (accetta il campo) ma il reasoning restava spento —
//     ecco il "non sta ragionando". Ora per Freepi mandiamo "high"
//     (su Bedrock Mantle il massimo dello schema resta "high"; Kimi K3 su
//     Bedrock vuole "max" ed è gestito a parte). Il server Freepi limita
//     l'output a 32.768 token: il minimo forzato per Freepi è 32.768, non
//     100.000. Se l'API rifiuta il parametro, il proxy riprova senza
//     reasoning (solo su 400/422), invece di far fallire la chat.
//
//     Per verificare che stia ragionando davvero, il log registra:
//       - reasoningDetected: il testo del reasoning è arrivato (e in che
//         campo: reasoning_content, reasoning, reasoning_text, thinking,
//         reasoning_details...; vedi getReasoningText);
//       - reasoningTokens: usage.completion_tokens_details.reasoning_tokens
//         (o usage.reasoning_tokens), quando Freepi lo riporta;
//       - debugInfo (solo se reasoningDetected è false, visibile in
//         ?log=json): nomi dei campi della risposta e conteggi token, mai il
//         contenuto. Serve a capire se Freepi omette il testo del reasoning
//         (token > 0 ma nessun campo) oppure se il reasoning non parte
//         proprio (token = 0/assenti). Nota: Janitor AI può non mostrare il
//         blocco reasoning anche quando il modello ragiona; il log dice la
//         verità sulla risposta upstream. Con stream:true il reasoning
//         arriva nei chunk SSE e viene rilevato dal regex in handleRequest.
//
// 18b) "Pensa poco": con reasoning_effort "high" Freepi ragiona ma per
//      pochissimi token (misurato: 44 su 448) e non restituisce il testo del
//      reasoning (messageFields = role, content). Poiché i livelli oltre a
//      "high" non esistono nel CLI, il proxy aggiunge in testa al system
//      prompt (solo Freepi) il protocollo FREEPI_THINKING_DIRECTIVE in 8
//      passi (personaggio, scenario, world/lorebook, memoria, plugin,
//      cronologia, continuità, piano della risposta), dicendo di non
//      mostrare il ragionamento (si spegne con FREEPI_DEEP_THINKING=off).
//      Inoltre il livello si può provare al volo senza ridistribuire:
//      ?effort=max nella base URL oppure header x-reasoning-effort: max
//      (vince sul default, validato come parola di sole lettere; finisce nel
//      log come "effort:" e effortFromQuery).
//
// 19) Revisione e bug fix:
//     a) maxDuration: il vecchio "module.exports.config" NON viene letto
//        per le funzioni Node "pure" di Vercel. Aggiunto vercel.json con
//        {"functions":{"api/index.js":{"maxDuration":300}}}: senza quello
//        il timeout reale restava il default (10s Hobby). "config" resta
//        esportato per compatibilità ma da solo non basta.
//     b) client disconnect: ascoltava req "close", che in Node 16+ scatta
//        appena finito di leggere il body (quindi prima della risposta) e
//        cancellava lo stream all'istante. Ora si ascolta res "close" con
//        writableEnded=false, e si annulla davvero la chiamata upstream.
//     c) timeout: prima veniva cancellato appena arrivavano gli header,
//        quindi uno stream bloccato restava appeso fino al kill di Vercel.
//        Ora c'è un timeout di INATTIVITÀ per ogni read (si azzera a ogni
//        chunk) e un timeout per la lettura del body non-stream.
//     d) errore a metà stream: prima il catch tentava res.status().json()
//        dopo che gli header 200 erano già stati mandati (ERR_HTTP_HEADERS_SENT).
//        Ora si chiude lo stream SSE con un evento d'errore + [DONE].
//     e) retry senza reasoning: prima scattava su QUALSIASI errore (anche
//        401/429/contesto troppo lungo), raddoppiando inutilmente la
//        chiamata. Ora solo su 400/422 (o 5xx che citano esplicitamente il
//        reasoning).
//     f) header: non vengono più inoltrati cookie, x-proxy-key, origin,
//        referer, header x-forwarded-*; niente accept-encoding (così i byte
//        SSE arrivano non compressi e possono essere inoltrati così come
//        sono). Le chiavi lato server non trapelano al client.
//     g) il prefisso "/model" e i nomi modello vengono normalizzati (trim,
//        case-insensitive per il routing) senza alterare l'id inviato a
//        Bedrock/Freepi.
//     h) auto-correzione di routing: ora itera (fino a 4 tentativi) invece
//        di correggere UNA sola dimensione; quindi modelli che richiedono
//        insieme regione + prefisso + Responses API vengono instradati
//        correttamente anche se non sono in lista (era il limite noto del
//        punto 15).
//     i) rilevamento Responses-only: aggiunto anche il sintomo
//        "'max_tokens' is not supported with this model" (Gemma 4 e simili).
//     j) traduzione Responses API più robusta: content multimodale
//        (text→input_text/output_text, image_url→input_image), usage
//        convertito in formato Chat (prompt/completion/total_tokens),
//        finish_reason "length" quando la risposta è incompleta per
//        max_output_tokens, reasoning estratto anche da summary/content
//        array, fallback sul testo finale in response.completed se il
//        gateway non manda i delta, temperature/top_p rimossi per i
//        modelli reasoning-only quando il reasoning è attivo, max_completion_tokens
//        mappato su max_output_tokens.
//     k) stream: backpressure su res.write (attende "drain" se il client è
//        lento), log finale garantito una sola volta, chiusura pulita del
//        reader upstream.
//     l) body: gestiti Buffer, JSON non valido (400 invece di 500),
//        model mancante (400 con esempio), array al posto di oggetto.
//     m) il log (?log) mostra il provider (Bedrock/Freepi), l'eventuale
//        downgrade del reasoning, note di disconnessione e diagnostica.
//     n) il servizio di inferenza Freepi standalone è in dismissione
//        (avviso ufficiale: sunset imminente, rate limit più stretti;
//        alternative: CLI `npx free-pi-cli@latest` o Freepi Desktop).
//        Inoltre l'API richiede un consenso esplicito al primo turno
//        ("Reply I agree to continue"): il proxy NON lo invia al posto tuo,
//        va fatto una volta con un client/chiamata diretta. Vedi README.md.
//
// CONFIGURAZIONE (tutta opzionale, su Vercel > Project > Settings >
// Environment Variables — se non le imposti il proxy si comporta come la
// versione base, nessuna rottura):
//   BEDROCK_API_KEY   -> se impostata, il proxy la usa per Bedrock al posto
//                        di quella mandata da Janitor (così in Janitor puoi
//                        mettere un valore a caso e tenere la chiave vera
//                        solo su Vercel).
//   FREEPI_API_KEY    -> chiave della Freepi Inference API. Se impostata,
//                        viene usata per i modelli Freepi al posto di quella
//                        mandata dal client. Consigliata: così in Janitor/
//                        SillyTavern puoi mettere un valore qualsiasi.
//   FREEPI_BASE_URL   -> default https://inference.freepi.ai/v1 (cambiala
//                        solo se Freepi cambia dominio).
//   FREEPI_MIN_TOKENS -> default 32768 (tetto output lato server Freepi).
//   BEDROCK_RUNTIME_REGION, KIMI_K3_PROFILE, KIMI_K3_MIN_TOKENS -> opzioni
//                        per Kimi K3 (default: us-east-1, global, 32768).
//   PROXY_ACCESS_KEY  -> se impostata, il proxy accetta solo richieste che
//                        includono l'header "x-proxy-key" con questo
//                        valore. Protegge dal caso (comune) in cui qualcuno
//                        trovi l'URL del tuo proxy Vercel e lo usi a tue
//                        spese sul tuo account AWS/Freepi. Se è impostata,
//                        protegge anche la pagina di log qui sotto: in
//                        browser non puoi mandare header custom, quindi lì
//                        la stessa chiave si passa come "?key=...".
//
// ESEMPI DI MODELLO (campo "model" in Janitor/SillyTavern):
//   deepseek-v4.1-flash        -> Freepi, reasoning_effort high (massimo Freepi)
//   freepi/deepseek-v4.1-flash -> Freepi (forzato)
//   bedrock/deepseek.deepseek-v3 -> Bedrock (forzato)
//   openai.gpt-5.4             -> Bedrock (Responses API automatica)
//   moonshotai.kimi-k3         -> Bedrock bedrock-runtime (reasoning max)
//
// COME VEDERE IL LOG:
//   https://<tuo-progetto>.vercel.app/api/<nome-file>?log        (tabella HTML)
//   https://<tuo-progetto>.vercel.app/api/<nome-file>?log=json   (dati grezzi)
//   Aggiungi "&key=LA_TUA_PROXY_ACCESS_KEY" in fondo se hai impostato
//   PROXY_ACCESS_KEY. La pagina si aggiorna da sola ogni 15 secondi.
// ============================================================================

const config = {
  // 300s = default E massimo sul piano Hobby (con Fluid Compute, attivo di
  // default sui progetti nuovi). Su Pro/Enterprise si può salire fino a
  // 800s senza altro, o fino a 1800s (beta) con configurazione aggiuntiva.
  // NOTA: per le funzioni Node "pure" di Vercel questo export NON viene
  // letto; il valore che conta davvero è in vercel.json (functions ->
  // api/index.js -> maxDuration). Qui resta per compatibilità/documentazione.
  maxDuration: 300,
};

const DEFAULT_REGION = 'us-east-1'; // dove girano i tuoi modelli "principali" (gpt-oss, GLM, Kimi, MiniMax...)
const FALLBACK_REGION = 'us-west-2'; // seconda regione nota per Mantle: tentativo automatico se un modello nuovo non è raggiungibile sulla default
const FETCH_TIMEOUT_MS = 280_000; // resta sotto i 300s di maxDuration, per rispondere con un errore leggibile invece di un hard-kill
const MIN_MAX_TOKENS_WITH_REASONING = 100_000; // tetto alto "di margine": il modello lo usa solo se ne ha bisogno, non è un target

// --- Modelli serviti SOLO da bedrock-runtime (non esistono su Mantle) ---
const RUNTIME_REGION = process.env.BEDROCK_RUNTIME_REGION || 'us-east-1'; // il profilo global. funziona da qualsiasi regione commerciale
const KIMI_K3_MIN_TOKENS = Number(process.env.KIMI_K3_MIN_TOKENS) || 32_768; // il reasoning di K3 consuma molti token: max_tokens troppo bassi = risposta vuota
const KIMI_K3_RE = /^(?:(us|global)\.)?moonshotai\.kimi-k3$/i;

function isRuntimeModel(model = '') {
  return KIMI_K3_RE.test(model);
}

// --- Freepi Inference API (OpenAI Chat Completions compatibile) -----------
// In Janitor/SillyTavern basta scrivere il nome del modello COME SU FREEPI,
// es. "deepseek-v4.1-flash" (oppure "freepi/deepseek-v4.1-flash" per forzare).
// La chiave puo' stare in FREEPI_API_KEY su Vercel, altrimenti si usa quella
// mandata dal client (campo API key di Janitor/SillyTavern).
const FREEPI_BASE_URL = (process.env.FREEPI_BASE_URL || 'https://inference.freepi.ai/v1').replace(/\/+$/, '');
const FREEPI_CHAT_URL = `${FREEPI_BASE_URL}/chat/completions`;
// Il server Freepi limita l'output a 32.768 token (MAX_OUTPUT_TOKENS lato
// server): non ha senso chiedere i 100.000 usati per Bedrock.
const FREEPI_MIN_TOKENS = Number(process.env.FREEPI_MIN_TOKENS) || 32_768;
// Livello di reasoning mandato a Freepi. Il massimo disponibile per i modelli
// Freepi nel CLI ufficiale è "high" (pi non espone max/xhigh per Freepi):
// prima mandavamo "max", che Freepi accetta ma lascia il reasoning spento.
// Override manuale, se mai servisse: FREEPI_REASONING_EFFORT (es. "medium").
const FREEPI_REASONING_EFFORT = (process.env.FREEPI_REASONING_EFFORT || 'high').trim() || 'high';

// Freepi "pensa poco": con reasoning_effort "high" il modello ragiona (il log
// registra reasoning_tokens > 0) ma in modo brevissimo, e Freepi non manda
// nemmeno il testo del reasoning nella risposta. In più i livelli oltre a
// "high" non sono esposti dal CLI ufficiale. Per spingere il modello a
// ragionare più a lungo aggiungiamo una riga al system prompt (solo Freepi):
// dice di elaborare in profondità PRIMA di rispondere e di non far vedere il
// ragionamento. Si disattiva con FREEPI_DEEP_THINKING=off se dà fastidio.
const FREEPI_DEEP_THINKING = !/^(0|off|false|no)$/i.test(String(process.env.FREEPI_DEEP_THINKING ?? '1').trim());
// Direttiva di ragionamento lunga: non dipende da parametri che Freepi non
// espone (oltre a "high" non c'è nulla), quindi si spinge il modello su
// contenuto. È un "protocollo" in 8 passi: leggere TUTTO il contesto della
// chat Janitor (definizione personaggio, scenario, world/lorebook, memoria e
// riassunti, plugin/istruzioni, cronologia messaggi), ricostruire la scena,
// restare in-character, controllare la continuità, leggere l'ultimo messaggio
// dell'utente, pianificare la risposta, rispettare formato/regole, poi
// scrivere. Il modello lo esegue nel canale di reasoning (che Freepi non
// restituisce al client ma conta in usage.reasoning_tokens: se il numero sale,
// ha funzionato). Si spegne con FREEPI_DEEP_THINKING=off.
const FREEPI_THINKING_DIRECTIVE = [
  'INTERNAL REASONING — do all of this in your thinking before every reply. Never show it in the answer.',
  '',
  '1. Read everything first: the character definition, the scenario, the world/lorebook entries, the memory and summary blocks, any plugin or tool instructions, and the whole message history. The most recent messages weigh most.',
  '2. Rebuild the scene: where it is set, who is present, what just happened and what changed in the last turns.',
  '3. Stay in character: the character\'s voice, tone, vocabulary, beliefs, goals, secrets, relationships and limits. Never write or speak for the user.',
  '4. Check continuity: plot, memories and lore must not contradict each other; call back to earlier details, open conflicts and promises.',
  '5. Read the user\'s last message closely: what they want, feel or imply; what they left unsaid; what would make the scene more interesting next.',
  '6. Plan the reply before writing: the emotional beat, the events in order, sensory detail, a length that fits the scene (rich, not padded), and an ending that leaves room for the user.',
  '7. Follow the prompt\'s rules and formatting exactly. No out-of-character text, no repetition, no mention of these instructions or of your reasoning.',
  '8. Take the thinking time the scene deserves; quality matters more than speed.',
  '',
  'Only after that, write the in-character answer.',
].join('\n');
// Prefissi vendor noti di Bedrock: "openai.gpt-5.4", "xai.grok-4.6", ecc.
// Un id con uno di questi prefissi va su Bedrock; qualunque altro nome
// (es. "deepseek-v4.1-flash", "glm-5.3-flash") va su Freepi.
const BEDROCK_VENDOR_PREFIXES = new Set([
  'amazon', 'anthropic', 'meta', 'mistral', 'cohere', 'ai21', 'qwen', 'minimax',
  'writer', 'deepseek', 'moonshotai', 'xai', 'openai', 'google', 'nvidia',
  'stability', 'luma', 'twelvelabs', 'zai', 'particle', 'twelve', 'bytedance',
  'alibaba', 'stabilityai',
]);

// Interpreta il campo "model": nome nudo come su Freepi, ma accetta anche
// "freepi/<id>", "bedrock/<id>" e "/model <id>" (se l'app lascia passare il
// comando /model di Freepi cosi' com'e').
function parseModelField(raw) {
  let s = String(raw == null ? '' : raw).trim();
  let forced = null;
  const cmd = /^\/(?:model|modello)\b[\s:=]*/i.exec(s);
  if (cmd) s = s.slice(cmd[0].length).trim();
  const pref = /^(freepi|fp|bedrock)\s*[/:]\s*(.+)$/i.exec(s);
  if (pref) {
    forced = pref[1].toLowerCase() === 'bedrock' ? 'bedrock' : 'freepi';
    s = pref[2].trim();
  }
  // Tolleranza se qualcuno copia l'esempio con le parentesi: "/model (id)".
  const paren = /^\((.+)\)$/.exec(s);
  if (paren) s = paren[1].trim();
  return { model: s, forced };
}

function isBedrockModelId(model) {
  const id = String(model);
  if (!id.includes('.')) return false;
  return BEDROCK_VENDOR_PREFIXES.has(id.split('.')[0].toLowerCase());
}

function classifyModel(raw) {
  const { model, forced } = parseModelField(raw);
  let freepi;
  if (forced === 'freepi') freepi = true;
  else if (forced === 'bedrock') freepi = false;
  else if (isRuntimeModel(model)) freepi = false;
  else freepi = !isBedrockModelId(model);
  return { model, freepi };
}



// "moonshotai.kimi-k3" -> "global.moonshotai.kimi-k3" (inference profile
// obbligatorio). Se Janitor manda già us./global. lo lascia com'è.
function normalizeModelId(model = '') {
  const m = KIMI_K3_RE.exec(model);
  if (!m) return model;
  if (m[1]) return model.toLowerCase();
  const profile = (process.env.KIMI_K3_PROFILE || 'global').toLowerCase() === 'us' ? 'us' : 'global';
  return `${profile}.moonshotai.kimi-k3`;
}

function bedrockRuntimeUrl(region) {
  return `https://bedrock-runtime.${region}.amazonaws.com/openai/v1/chat/completions`;
}

// Adatta il body ai modelli Bedrock PRIMA della copia di sicurezza per il
// retry, così anche il retry parte già corretto. Muta body in-place.
function prepareBodyForRuntime(body) {
  if (isRuntimeModel(body.model)) {
    body.model = normalizeModelId(body.model);
    if (body.max_tokens != null && body.max_completion_tokens == null) {
      body.max_completion_tokens = body.max_tokens;
    }
    delete body.max_tokens;
    return;
  }
  // Mantle (Chat Completions e Responses) usa max_tokens / max_output_tokens,
  // non max_completion_tokens: se il client manda solo quello, lo rinominiamo
  // (prima restava e poteva essere rifiutato come parametro sconosciuto).
  if (body.max_completion_tokens != null && body.max_tokens == null) {
    body.max_tokens = body.max_completion_tokens;
  }
  delete body.max_completion_tokens;
}

// Alcuni modelli su Mantle vogliono il path "/openai/v1/..." invece del
// normale "/v1/...", ma restano sulla Chat Completions API: non è
// deducibile dal nome/vendor del modello, AWS lo documenta caso per caso
// nella model card. ATTENZIONE: questo è diverso dai modelli in
// RESPONSES_API_MODELS qui sotto, che non parlano Chat Completions affatto
// (vedi punti 12 e 13).
const OPENAI_PREFIX_MODELS = new Set([
  'xai.grok-4.3',
  'xai.grok-4.6',
]);

// Famiglia OpenAI "frontier" (GPT-5.4 in su) e famiglia Gemma 4 (E2B, 31B,
// 26B-A4B) su Bedrock Mantle: NON parlano Chat Completions in modo
// completo, solo la Responses API (/openai/v1/responses, formato diverso
// — vedi punto 12 e 13, e le funzioni toResponsesRequestBody/
// toChatCompletionsResponse più sotto). Per Gemma 4 il sintomo è diverso
// da GPT-5.6 (non rifiuta l'endpoint, rifiuta il parametro max_tokens),
// ma la causa e la correzione sono le stesse: la documentazione AWS
// conferma che su Mantle il reasoning per Gemma 4 si abilita solo tramite
// la Responses API. GPT-OSS (gpt-oss-120b/20b) invece sta bene su Chat
// Completions standard e NON va messo qui.
const RESPONSES_API_MODELS = new Set([
  'openai.gpt-5.4',
  'openai.gpt-5.5',
  'openai.gpt-5.6-sol',
  'openai.gpt-5.6-terra',
  'openai.gpt-5.6-luna',
  'google.gemma-4-31b',
  'google.gemma-4-e2b',
  'google.gemma-4-26b-a4b',
]);

// Modelli nuovi (non ancora nella lista sopra) scoperti "sul campo" perché
// hanno risposto con lo stesso errore "does not support .../chat/completions
// API": si azzera come routeCache al riavvio dell'istanza, ma nel frattempo
// evita un tentativo a vuoto per le chiamate successive allo stesso modello.
const responsesModeCache = new Set();

function usesResponsesApi(model) {
  return RESPONSES_API_MODELS.has(model) || responsesModeCache.has(model);
}

// Alcuni modelli sono disponibili SOLO in regioni specifiche (rollout
// progressivo AWS, non tutte le regioni hanno tutti i modelli). Chiamarli
// sulla regione sbagliata dà "model ... isn't supported on this route"
// anche col prefisso /openai/ corretto — è un errore diverso da quello del
// prefisso, gestito separatamente qui sotto.
const MODEL_REGION_HINTS = {
  'xai.grok-4.3': 'us-west-2', // unica regione supportata al momento
  'xai.grok-4.6': 'us-west-2', // confermato dal model card AWS: stessa combinazione di grok-4.3
  'openai.gpt-5.5': 'us-east-2',
  'openai.gpt-5.4': 'us-east-2',
};

// Ricorda, per la durata dell'istanza Lambda "calda", la combinazione
// regione+prefisso confermata per un dato modello (hint sopra + scoperte
// per tentativi) — così un modello nuovo che AWS aggiunge domani si
// auto-corregge dopo il primo tentativo, senza editare il file.
const routeCache = new Map();

function resolveRoute(model) {
  if (routeCache.has(model)) return routeCache.get(model);
  return {
    region: MODEL_REGION_HINTS[model] || DEFAULT_REGION,
    prefix: OPENAI_PREFIX_MODELS.has(model),
  };
}

function bedrockUrl(region, useOpenAIPrefix) {
  const base = `https://bedrock-mantle.${region}.api.aws`;
  return useOpenAIPrefix ? `${base}/openai/v1/chat/completions` : `${base}/v1/chat/completions`;
}

// URL della Responses API (sempre col prefisso /openai/, non c'è una
// variante senza — vedi punto 12).
function bedrockResponsesUrl(region) {
  return `https://bedrock-mantle.${region}.api.aws/openai/v1/responses`;
}

// Tre segnali di routing/protocollo distinti restituiti da AWS: uno per
// "modello non disponibile in questa regione", uno per "manca il prefisso
// /openai/", uno per "questo modello non parla affatto Chat Completions,
// solo Responses API" (vedi punto 12). Nessuno dei tre è un rifiuto sui
// parametri della richiesta (quello lo gestisce già il retry-senza-
// reasoning più sotto nell'handler).
function isRegionRoutingError(errorText = '') {
  return /isn'?t supported on this route/i.test(errorText);
}
function isPrefixRoutingError(errorText = '') {
  return /is not enabled for this account/i.test(errorText);
}
function isResponsesOnlyError(errorText = '') {
  return /does(?:n't| not)\s*support the ['"][^'"]*\/chat\/completions['"]?\s*API/i.test(errorText)
    // Sintomo Gemma 4 / altri modelli: non rifiutano l'endpoint ma il
    // parametro max_tokens (su Mantle quei modelli vanno via Responses API).
    || /['"]?max_(?:completion_)?tokens['"]?\s+is not supported with this model/i.test(errorText);
}

// Il retry "senza reasoning" deve scattare solo quando la richiesta e' stata
// rifiutata per un problema di parametri (400/422), non per auth, rate limit,
// contesto troppo lungo, ecc. — altrimenti si raddoppia inutilmente la
// chiamata (e si aspetta due volte) senza nessuna possibilita' di successo.
function shouldRetryWithoutReasoning(status, errorText = '') {
  if (status === 400 || status === 422) return true;
  // Alcuni errori 5xx di Bedrock sono causati da un parametro reasoning non
  // supportato dal modello: in quel caso vale la pena riprovare senza.
  if (status >= 500 && /reasoning|thinking|effort/i.test(errorText)) return true;
  return false;
}

// Modelli per cui NON ha senso forzare il reasoning (classificatori/guardrail,
// modelli vision-only...). Pattern testati come substring case-insensitive
// sull'id del modello mandato da Janitor.
const NO_REASONING_PATTERNS = [
  /safeguard/i,      // openai.gpt-oss-safeguard-20b / 120b: modelli guardrail, non da chat/RP
  /palmyra-vision/i, // modello vision-only
];

// Override manuali per modelli specifici. Se con i test scopri che un
// modello vuole una forma diversa da "reasoning_effort", aggiungilo qui:
// non serve toccare il resto del file. "match" viene testato con .test(model).
const REASONING_OVERRIDES = [
  // Esempio (disattivato) — alcuni test informali su GLM-4.7-flash suggeriscono
  // che voglia un booleano invece dell'effort scalare. Se il retry scatta
  // sempre su questo modello, prova a scommentare:
  // { match: /zai\.glm-4\.7-flash/i, params: { reasoning: { enabled: true } } },
  // Kimi K3: reasoning bloccato esplicitamente a "max" (valori Moonshot: low | high | max).
  // Se Bedrock rifiutasse il campo, il retry senza reasoning ricade sul default di K3, che è già "max".
  { match: /moonshotai\.kimi-k3/i, params: { reasoning_effort: 'max' }, minTokens: KIMI_K3_MIN_TOKENS, tokenField: 'max_completion_tokens' },
  // Freepi / DeepSeek V4.1 Flash: supporta il reasoning con effort
  // regolabile, ma il CLI ufficiale Freepi (pi) lascia disponibili solo i
  // livelli base per i modelli Freepi: il massimo vale "high" (non "max",
  // che il server accetta ma lascia il reasoning spento).
  { match: /deepseek-v4\.1/i, params: { reasoning_effort: FREEPI_REASONING_EFFORT }, minTokens: FREEPI_MIN_TOKENS, tokenField: 'max_tokens', freepiOnly: true },
];

// Se true, aggiunge anche una direttiva nel system prompt che spinge il
// modello a ragionare step-by-step in testo normale. Utile SOLO per modelli
// senza un vero canale di reasoning separato (quindi che ignorano
// reasoning_effort) — per tutti gli altri è ridondante, e per il roleplay
// rischia di far comparire il ragionamento dentro la risposta in-character.
// Di default disattivato.
const INJECT_SYSTEM_PROMPT_DIRECTIVE = false;
const THINKING_DIRECTIVE =
  'Ragiona internamente passo-passo prima di rispondere, mantenendo la risposta visibile solo nel personaggio (in-character), senza mostrare il ragionamento.';

function shouldSkipReasoning(model = '') {
  return NO_REASONING_PATTERNS.some((re) => re.test(model));
}

function findOverride(model = '', provider = 'bedrock') {
  return REASONING_OVERRIDES.find((o) => o.match.test(model) && (!o.freepiOnly || provider === 'freepi'));
}

// Adatta il body per Freepi PRIMA della copia di sicurezza per il retry.
// Muta body in-place. Accetta "developer" (lo standard OpenAI nuovo) e lo
// converte in "system", che e' quello che i modelli DeepSeek capiscono.
function prepareBodyForFreepi(body) {
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg && msg.role === 'developer') msg.role = 'system';
    }
  }
  // Freepi/DeepSeek usa max_tokens; se l'app manda solo max_completion_tokens
  // lo rinomina, cosi' il controllo del minimo token sotto lavora sempre
  // sullo stesso campo.
  if (body.max_completion_tokens != null && body.max_tokens == null) {
    body.max_tokens = body.max_completion_tokens;
  }
  delete body.max_completion_tokens;
}

function maybeInjectSystemDirective(body) {
  if (!INJECT_SYSTEM_PROMPT_DIRECTIVE || !Array.isArray(body.messages)) return;
  const systemMsg = body.messages.find((m) => m.role === 'system');
  if (systemMsg) {
    systemMsg.content = `${THINKING_DIRECTIVE}\n\n${systemMsg.content}`;
  } else {
    body.messages.unshift({ role: 'system', content: THINKING_DIRECTIVE });
  }
}

// Direttiva "pensa più a lungo" per i modelli Freepi: si aggiunge in testa al
// primo messaggio system (o ne crea uno). Non tocca i messaggi della chat.
function injectFreepiThinkingDirective(body) {
  if (!FREEPI_DEEP_THINKING || !Array.isArray(body.messages)) return;
  const systemMsg = body.messages.find((m) => m && m.role === 'system' && typeof m.content === 'string');
  if (systemMsg) {
    if (systemMsg.content.includes('INTERNAL REASONING')) return; // già presente
    systemMsg.content = `${FREEPI_THINKING_DIRECTIVE}\n\n${systemMsg.content}`;
  } else {
    body.messages.unshift({ role: 'system', content: FREEPI_THINKING_DIRECTIVE });
  }
}

// Muta `body` in-place aggiungendo il reasoning "al massimo" nella forma
// giusta per il modello richiesto, e restituisce una copia PROFONDA del
// body originale (pre-modifica) da usare per il retry di sicurezza.
function applyMaxThinking(body, provider = 'bedrock', requestedEffort = undefined) {
  const original = structuredClone(body); // clone profondo: niente reference condivise con body.messages
  const model = body.model || '';
  const skip = shouldSkipReasoning(model);
  // Livello scelto per Freepi: l'eventuale ?effort=... della richiesta vince
  // sul default (utile per provare max/xhigh senza ridistribuire).
  const eff = provider === 'freepi' && requestedEffort ? requestedEffort : FREEPI_REASONING_EFFORT;

  if (!skip) {
    const override = findOverride(model, provider);
    if (override) {
      Object.assign(body, override.params);
      if (provider === 'freepi') body.reasoning_effort = eff;
    } else if (provider === 'freepi') {
      // Freepi: il CLI ufficiale manda reasoning_effort fino a "high" per i
      // modelli Freepi (max/xhigh non sono livelli disponibili lì).
      body.reasoning_effort = eff;
    } else {
      // Campo unico documentato da AWS per bedrock-mantle Chat Completions,
      // valido "for all Amazon Bedrock models powered by Project Mantle".
      body.reasoning_effort = 'high';
    }

    const tokenField = (override && override.tokenField) || 'max_tokens';
    const minTokens = (override && override.minTokens)
      || (provider === 'freepi' ? FREEPI_MIN_TOKENS : MIN_MAX_TOKENS_WITH_REASONING);
    if (!body[tokenField] || body[tokenField] < minTokens) {
      body[tokenField] = minTokens;
    }

    maybeInjectSystemDirective(body);
    if (provider === 'freepi') injectFreepiThinkingDirective(body);
  }

  return { originalBody: original, wasModified: !skip };
}

// ============================================================================
// LOG DELLE CHIAMATE (in-memory) — vedi punto 11 in cima al file
// ============================================================================
const MAX_LOG_ENTRIES = 50; // quante richieste tenere (in memoria, e nel database persistente se collegato)
const REASONING_PREVIEW_CHARS = 400; // quanti caratteri di reasoning salvare nell'anteprima

const requestLog = [];
let logCounter = 0;

// ----------------------------------------------------------------------
// Persistenza opzionale del log su Upstash Redis (via Vercel Marketplace:
// Storage -> Marketplace -> Upstash, poi ridispiega). Se colleghi un
// database, Vercel/Upstash aggiungono da soli le variabili d'ambiente con
// le credenziali — controlliamo due nomi possibili perché a seconda
// dell'integrazione usata Vercel imposta l'uno o l'altro:
// UPSTASH_REDIS_REST_URL/TOKEN (nome nativo Upstash) oppure
// KV_REST_API_URL/TOKEN (nome storico di Vercel KV, alcune integrazioni
// lo usano ancora). Se NESSUNA delle due è impostata, il proxy si
// comporta esattamente come prima: solo log in memoria, nessun errore.
// ----------------------------------------------------------------------
const REDIS_LOG_KEY = 'bedrock-proxy:log';

function redisCredentials() {
  return {
    url: process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN,
  };
}

// Esegue più comandi Redis in una sola chiamata HTTP (endpoint "pipeline"
// di Upstash), per non aggiungere due round-trip di rete a ogni
// richiesta. Non lancia mai: se Redis non è configurato, non risponde, o
// le credenziali sono sbagliate, restituisce null e chi chiama ricade sul
// solo log in memoria — il proxy continua a funzionare comunque.
async function redisPipeline(commands) {
  const { url, token } = redisCredentials();
  if (!url || !token) return null;
  try {
    const res = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function persistLogEntry(record) {
  await redisPipeline([
    ['LPUSH', REDIS_LOG_KEY, JSON.stringify(record)],
    ['LTRIM', REDIS_LOG_KEY, '0', String(MAX_LOG_ENTRIES - 1)],
  ]);
}

// Restituisce l'array delle voci persistite su Redis, oppure null se Redis
// non è configurato/raggiungibile (cosi' chi chiama sa di dover ricadere
// sul log in memoria, invece di credere per errore che il log sia vuoto).
async function readPersistedLog() {
  const result = await redisPipeline([['LRANGE', REDIS_LOG_KEY, '0', String(MAX_LOG_ENTRIES - 1)]]);
  const raw = result && result[0] && result[0].result;
  if (!Array.isArray(raw)) return null;
  return raw.map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

async function pushLog(entry) {
  logCounter += 1;
  const record = { id: logCounter, ts: new Date().toISOString(), ...entry };
  requestLog.unshift(record);
  if (requestLog.length > MAX_LOG_ENTRIES) requestLog.length = MAX_LOG_ENTRIES;
  // Stampato anche nei log "veri" di Vercel (utili come backup a brevissimo
  // termine: 1 ora sul piano Hobby). La vera persistenza, se collegata,
  // è quella su Redis qui sotto — l'unica che sopravvive al riavvio
  // dell'istanza serverless.
  console.log('[bedrock-proxy]', JSON.stringify(record));
  await persistLogEntry(record); // no-op silenzioso se Redis non è configurato
  return record;
}

// Legge il testo del reasoning da un messaggio di risposta già parsato
// (risposta non-stream). Il nome campo standard è "reasoning_content"
// (DeepSeek/OpenAI-compatibili), ma i gateway usano anche "reasoning",
// "reasoning_text", "thinking" o "reasoning_details" (formato OpenRouter).
// Restituisce la prima forma non vuota. Aggiungi qui eventuali nuovi campi.
function getReasoningText(message) {
  if (!message || typeof message !== 'object') return null;
  const fromValue = (v) => {
    if (typeof v === 'string') return v.trim() ? v : null;
    if (Array.isArray(v)) {
      for (const part of v) {
        const t = fromValue(part);
        if (t) return t;
      }
      return null;
    }
    if (v && typeof v === 'object') {
      for (const key of ['content', 'text', 'summary', 'reasoning']) {
        const t = fromValue(v[key]);
        if (t) return t;
      }
    }
    return null;
  };
  for (const field of ['reasoning_content', 'reasoning', 'reasoning_text', 'thinking', 'analysis']) {
    const t = fromValue(message[field]);
    if (t) return t;
  }
  // OpenRouter: reasoning_details: [{ type: 'reasoning.text', text: '...' }, ...]
  if (Array.isArray(message.reasoning_details)) {
    for (const d of message.reasoning_details) {
      if (!d || typeof d !== 'object') continue;
      if (typeof d.text === 'string' && d.text.trim()) return d.text;
      if (typeof d.summary === 'string' && d.summary.trim()) return d.summary;
      if (d.reasoning && typeof d.reasoning === 'string' && d.reasoning.trim()) return d.reasoning;
    }
  }
  return null;
}

// Token di reasoning riportati da usage (OpenAI / DeepSeek / OpenRouter).
function getReasoningTokenCount(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const candidates = [
    usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens,
    usage.output_tokens_details && usage.output_tokens_details.reasoning_tokens,
    usage.reasoning_tokens,
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
    if (typeof c === 'string' && c.trim() !== '' && Number.isFinite(Number(c))) return Number(c);
  }
  return null;
}

// Diagnostica leggera per una risposta non-stream di Chat Completions:
// SOLO nomi dei campi e conteggi token, mai il contenuto della chat.
// Serve a capire, quando reasoningDetected è false, se Freepi ha prodotto
// token di reasoning e con che nome di campo li espone.
function describeChatResponse(data) {
  const usage = data && typeof data === 'object' ? data.usage : null;
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const message = choice && typeof choice === 'object' ? choice.message : null;
  const details = usage && typeof usage.completion_tokens_details === 'object' && usage.completion_tokens_details
    ? usage.completion_tokens_details
    : null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    topLevelFields: data && typeof data === 'object' ? Object.keys(data).slice(0, 25) : [],
    choiceFields: choice && typeof choice === 'object' ? Object.keys(choice).slice(0, 25) : [],
    messageFields: message && typeof message === 'object' ? Object.keys(message).slice(0, 40) : [],
    finishReason: choice && typeof choice === 'object' ? (choice.finish_reason ?? null) : null,
    usageFields: usage && typeof usage === 'object' ? Object.keys(usage).slice(0, 30) : [],
    usageDetailFields: details ? Object.keys(details).slice(0, 30) : [],
    promptTokens: num(usage && usage.prompt_tokens),
    completionTokens: num(usage && usage.completion_tokens),
    totalTokens: num(usage && usage.total_tokens),
    reasoningTokens: getReasoningTokenCount(usage),
  };
}

function escapeHtml(str = '') {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function renderLogHtml(entries, persistent) {
  const rows = entries.map((e) => {
    const compat = e.reasoningSkipped
      ? '<span class="tag tag-grey">non richiesto</span>'
      : e.reasoningAccepted
        ? '<span class="tag tag-green">compatibile</span>'
        : '<span class="tag tag-red">rifiutato</span>';
    const reasoning = e.reasoningDetected
      ? '<span class="tag tag-green">sì</span>'
      : '<span class="tag tag-grey">no</span>';
    const status = e.ok === false
      ? `<span class="tag tag-red">${escapeHtml(e.httpStatus ?? 'errore')}</span>`
      : `<span class="tag tag-green">${escapeHtml(e.httpStatus ?? 'ok')}</span>`;
    const preview = e.reasoningPreview
      ? `<details><summary>anteprima ragionamento</summary><pre>${escapeHtml(e.reasoningPreview)}</pre></details>`
      : '';
    const note = [
      e.provider === 'freepi' ? 'Freepi' : (e.provider === 'bedrock' ? 'Bedrock' : 'provider n/d'),
      e.responsesMode ? 'via Responses API' : '',
      e.routeAutoCorrected ? 'route auto-corretta' : '',
      e.usedFallbackWithoutReasoning ? 'retry senza reasoning' : '',
      e.usedOverride ? 'override reasoning' : '',
      e.reasoningTokens != null ? `token reasoning: ${e.reasoningTokens}` : '',
      e.reasoningEffort ? `effort: ${e.reasoningEffort}` : '',
      e.note ? escapeHtml(e.note) : '',
      e.debugInfo ? 'diagnostica in ?log=json' : '',
      e.error ? `errore: ${escapeHtml(e.error)}` : '',
    ].filter(Boolean).join(' · ');
    return `<tr>
      <td>${escapeHtml(new Date(e.ts).toLocaleTimeString('it-IT'))}</td>
      <td>${escapeHtml(e.model)}</td>
      <td>${compat}</td>
      <td>${reasoning}${preview}</td>
      <td>${status}</td>
      <td class="url">${escapeHtml(e.url || '')}</td>
      <td class="note">${note}</td>
    </tr>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Log proxy Bedrock + Freepi</title>
<meta http-equiv="refresh" content="15">
<style>
  body { background:#111; color:#eee; font-family:-apple-system,Segoe UI,Roboto,sans-serif; margin:0; padding:16px; }
  h1 { font-size:18px; margin:0 0 4px; }
  p.sub { color:#999; font-size:13px; margin:0 0 16px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid #333; vertical-align:top; }
  th { color:#999; font-weight:600; }
  .tag { display:inline-block; padding:2px 8px; border-radius:10px; font-size:12px; white-space:nowrap; }
  .tag-green { background:#1e4620; color:#7ee787; }
  .tag-red { background:#4a1e1e; color:#ff8080; }
  .tag-grey { background:#333; color:#aaa; }
  .url { font-family:monospace; font-size:11px; color:#999; word-break:break-all; }
  .note { font-size:11px; color:#e0a030; }
  pre { white-space:pre-wrap; font-size:11px; color:#ccc; background:#1a1a1a; padding:8px; border-radius:6px; max-width:60ch; }
  details summary { cursor:pointer; color:#7aa2f7; font-size:12px; margin-top:4px; }
</style>
</head>
<body>
<h1>Log chiamate proxy Bedrock + Freepi</h1>
<p class="sub">${entries.length} richiest${entries.length === 1 ? 'a' : 'e'} · ${persistent ? '<span class="tag tag-green">storico persistente (Redis)</span>' : '<span class="tag tag-grey">solo memoria di questa istanza</span>'} · si aggiorna da sola ogni 15s · <a href="?log=json" style="color:#7aa2f7">vedi JSON</a></p>
<table>
<tr><th>Ora</th><th>Modello</th><th>Reasoning</th><th>Sta ragionando?</th><th>Stato</th><th>URL</th><th>Note</th></tr>
${rows || '<tr><td colspan="7">Nessuna richiesta ancora registrata.</td></tr>'}
</table>
</body>
</html>`;
}

// GET (o qualsiasi metodo diverso da POST/OPTIONS): senza "?log" risponde
// come prima ("Proxy Vercel Attivo!"), così non cambia nulla per eventuali
// health-check. Con "?log" mostra la tabella, con "?log=json" i dati grezzi.
// Se è collegato Redis, legge lo storico persistente da lì; altrimenti
// ricade sul log in memoria di questa istanza (comportamento di prima).
async function handleStatusOrLog(req, res) {
  const query = req.query || {};
  if (!('log' in query)) {
    return res.status(200).send('Proxy Vercel Attivo!');
  }

  if (process.env.PROXY_ACCESS_KEY) {
    const provided = req.headers['x-proxy-key'] || query.key;
    if (provided !== process.env.PROXY_ACCESS_KEY) {
      return res.status(401).json({ error: "Non autorizzato: aggiungi &key=LA_TUA_PROXY_ACCESS_KEY all'URL." });
    }
  }

  const persisted = await readPersistedLog();
  const entries = persisted || requestLog;
  const usingPersistent = Boolean(persisted);

  if (query.log === 'json') {
    return res.status(200).json({ count: entries.length, persistent: usingPersistent, entries });
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(renderLogHtml(entries, usingPersistent));
}

// POST JSON con timeout "fino agli header" + possibilita' di annullare la
// richiesta quando il client si disconnette (signal esterno). Il timeout NON
// copre la lettura dello stream: per quella c'e' un timeout di inattivita'
// nel ciclo di lettura (idleRead), altrimenti un upstream che manda gli
// header e poi si blocca resterebbe appeso fino al kill di Vercel.
async function postJson(url, body, headers, timeoutMs, signal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    return await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

// fetchBedrock e' rimasto come alias per compatibilita' con il resto del file
// (stessa firma, con in piu' il signal opzionale).
function fetchBedrock(body, headers, url, timeoutMs, signal) {
  return postJson(url, body, headers, timeoutMs, signal);
}

// Esegue una promise con timeout; usata per leggere il body delle risposte
// non-stream (header gia' arrivati, body che potrebbe bloccarsi).
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(message || 'Timeout inattivo nella lettura della risposta upstream.'), { code: 'UPSTREAM_IDLE_TIMEOUT' }));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Unico punto di lettura dello stream upstream, con timeout di INATTIVITA'
// (si azzera a ogni chunk ricevuto: un reasoning lungo che continua a
// produrre eventi non viene interrotto, uno stream davvero bloccato si').
function idleRead(reader, ms) {
  return withTimeout(reader.read(), ms, 'Timeout inattivo: lo stream upstream non manda dati.');
}

// Header per Freepi: solo il minimo indispensabile, niente cookie/header del
// client (a parte l'Authorization se la chiave non e' su Vercel).
function freepiHeaders(req, stream) {
  const key = envApiKey('FREEPI_API_KEY') || bearerFromRequest(req);
  if (!key) return null;
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${key}`,
    accept: stream ? 'text/event-stream' : 'application/json',
  };
}

function envApiKey(name) {
  const raw = String(process.env[name] || '').trim();
  return raw.replace(/^Bearer\s+/i, '');
}

function bearerFromRequest(req) {
  const auth = req.headers && req.headers.authorization;
  if (typeof auth === 'string' && auth.trim()) return auth.trim().replace(/^Bearer\s+/i, '');
  const alt = req.headers && (req.headers['x-api-key'] || req.headers['x-freepi-key']);
  if (typeof alt === 'string' && alt.trim()) return alt.trim();
  return '';
}

// ============================================================================
// TRADUZIONE Chat Completions <-> Responses API — vedi punto 12 in cima al
// file. Isolata qui apposta: il resto del proxy (retry, logging, streaming
// verso Janitor/SillyTavern) continua a lavorare solo in "linguaggio" Chat
// Completions, senza sapere che sotto, per questi modelli, sta succedendo
// altro.
// ============================================================================

// body Chat Completions (messages, reasoning_effort, max_tokens, ...) ->
// body Responses API (input, reasoning.effort, max_output_tokens, ...).
// Converte il content di un messaggio Chat Completions nel formato accettato
// dall'input della Responses API. Il testo semplice resta una stringa;
// gli array (multimodale) vanno rimappati: i tipi Chat "text"/"image_url"
// NON sono validi nella Responses API, che vuole "input_text"/"input_image"
// (per l'utente) e "output_text" (per l'assistente).
function toResponsesContent(role, content) {
  if (typeof content === 'string' || content == null) return content == null ? '' : content;
  if (!Array.isArray(content)) return content;
  const textType = role === 'assistant' ? 'output_text' : 'input_text';
  return content.map((part) => {
    if (typeof part === 'string') return { type: textType, text: part };
    if (!part || typeof part !== 'object') return part;
    if (part.type === 'text' || part.type === 'input_text' || part.type === 'output_text') {
      return { type: textType, text: typeof part.text === 'string' ? part.text : '' };
    }
    if (part.type === 'image_url') {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url && part.image_url.url;
      return url ? { type: 'input_image', image_url: url } : part;
    }
    return part; // tipi già in formato Responses (input_image, input_file, ...)
  });
}

function toResponsesRequestBody(chatBody) {
  const input = (chatBody.messages || []).map((m) => {
    let role = m.role;
    if (role === 'developer') role = 'system'; // più compatibile lato Bedrock
    const item = { role, content: toResponsesContent(role, m.content) };
    // I messaggi con tool_call_id non hanno un equivalente diretto qui (il
    // proxy non traduce tools/tool_calls): si passano solo role+content.
    return item;
  });

  const responsesBody = { model: chatBody.model, input };

  if (chatBody.stream) responsesBody.stream = true;
  if (chatBody.reasoning_effort) responsesBody.reasoning = { effort: chatBody.reasoning_effort };
  if (typeof chatBody.max_tokens === 'number') responsesBody.max_output_tokens = chatBody.max_tokens;
  if (typeof chatBody.max_completion_tokens === 'number') responsesBody.max_output_tokens = chatBody.max_completion_tokens;
  if (typeof chatBody.temperature === 'number') responsesBody.temperature = chatBody.temperature;
  if (typeof chatBody.top_p === 'number') responsesBody.top_p = chatBody.top_p;

  // I modelli reasoning-only (GPT-5, o-series) sulla Responses API rifiutano
  // temperature/top_p diversi dal default quando il reasoning è attivo:
  // meglio non mandarli che far fallire la richiesta con un 400.
  if (responsesBody.reasoning && /gpt-5|(^|[.\/-])o[1-9]/i.test(String(chatBody.model || ''))) {
    delete responsesBody.temperature;
    delete responsesBody.top_p;
  }

  return responsesBody;
}

// risposta Responses API (già parsata) -> oggetto che assomiglia a una
// risposta Chat Completions, cosi' il resto del proxy (e Janitor/
// SillyTavern) non deve sapere che sotto e' cambiata API.
// Oltre al testo, restituisce anche una "forma" diagnostica degli item
// grezzi (solo type + nomi dei campi, MAI il contenuto: niente testo di
// chat nei log) — serve solo per capire, quando reasoningText risulta
// vuoto, come il modello struttura davvero la sua risposta su questo
// endpoint, invece di continuare a indovinare.
function describeItems(items) {
  if (!Array.isArray(items)) return null;
  return items.map((item) => ({
    type: item && item.type,
    keys: item && typeof item === 'object' ? Object.keys(item) : [],
  }));
}

function mapResponsesFinishReason(responsesJson) {
  if (responsesJson && responsesJson.status === 'incomplete') {
    const reason = responsesJson.incomplete_details && responsesJson.incomplete_details.reason;
    return reason === 'content_filter' ? 'content_filter' : 'length';
  }
  return 'stop';
}

// Traduce l'usage della Responses API (input_tokens/output_tokens) nella
// forma Chat Completions (prompt_tokens/completion_tokens/total_tokens):
// quella grezza non e' compatibile con i client.
function toChatUsage(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  const prompt = typeof usage.input_tokens === 'number' ? usage.input_tokens : (usage.prompt_tokens || 0);
  const completion = typeof usage.output_tokens === 'number' ? usage.output_tokens : (usage.completion_tokens || 0);
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : prompt + completion,
  };
  const reasoningTokens = usage.output_tokens_details && usage.output_tokens_details.reasoning_tokens;
  if (typeof reasoningTokens === 'number') out.completion_tokens_details = { reasoning_tokens: reasoningTokens };
  return out;
}

function toChatCompletionsResponse(responsesJson, model) {
  const items = Array.isArray(responsesJson.output) ? responsesJson.output : [];
  let text = '';
  let reasoningText = '';

  for (const item of items) {
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (typeof part.text === 'string') text += part.text;
      }
    } else if (typeof item.type === 'string' && item.type.includes('reasoning')) {
      // Il reasoning puo' comparire come testo diretto, come summary (array
      // di oggetti {type:'summary_text', text}) oppure come content array
      // (reasoning_text / text): copriamo tutte le forme senza duplicare
      // (di norma una sola di queste e' presente).
      const push = (s) => {
        if (typeof s === 'string' && s) reasoningText += s;
        else if (s && typeof s === 'object' && typeof s.text === 'string') reasoningText += s.text;
      };
      if (Array.isArray(item.content) && item.content.length) item.content.forEach(push);
      else if (Array.isArray(item.summary) && item.summary.length) item.summary.forEach(push);
      else if (typeof item.text === 'string') push(item.text);
    }
  }
  if (!text && typeof responsesJson.output_text === 'string') text = responsesJson.output_text;

  const message = { role: 'assistant', content: text };
  if (reasoningText) message.reasoning_content = reasoningText;

  const ccJson = {
    id: responsesJson.id || `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message,
      finish_reason: mapResponsesFinishReason(responsesJson),
    }],
    usage: toChatUsage(responsesJson.usage),
  };

  return { ccJson, outputShape: reasoningText ? null : describeItems(items) };
}

// Legge lo stream SSE della Responses API e lo ritraduce "al volo" (senza
// bufferizzare tutta la risposta) in uno stream SSE in stile Chat
// Completions: stessa forma (data: {"choices":[{"delta":{...}}]}) che il
// resto del proxy, Janitor/SillyTavern e il log di questo file già sanno
// leggere. I nomi esatti degli eventi Responses (response.output_text.delta,
// response.completed, ...) sono controllati con un match "contiene", non
// esatto, per tollerare piccole variazioni senza rompersi del tutto.
function createChatCompletionsSSEStream(upstreamBody, model, onDiagnostics) {
  const upstreamReader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const chatId = `chatcmpl-${Date.now()}`;
  let buffer = '';
  // Solo i NOMI dei tipi di evento visti (mai il contenuto/testo): serve a
  // capire, se "reasoning_content" non compare mai, se il modello manda
  // eventi di reasoning con un nome diverso da quello che riconosciamo.
  const seenEventTypes = new Set();
  let reasoningSeen = false;
  let diagnosticsSent = false;
  // Se il gateway non manda i delta ma solo l'oggetto finale in
  // response.completed, recuperiamo il testo da lì senza duplicarlo quando i
  // delta sono invece già stati inoltrati.
  let emittedContent = false;
  let emittedReasoning = false;
  const sendDiagnostics = () => {
    if (diagnosticsSent || !onDiagnostics) return;
    diagnosticsSent = true;
    onDiagnostics({ seenEventTypes: [...seenEventTypes], reasoningSeen });
  };

  function chunk(delta, finishReason = null, usage) {
    const payload = {
      id: chatId,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
    if (usage) payload.usage = usage;
    return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
  }

  return new ReadableStream({
    // IMPORTANTE: se un chunk contiene solo eventi che ignoriamo (es. il
    // "response.created" iniziale, presente in ogni risposta reale), pull()
    // non può limitarsi a tornare senza accodare nulla — Node NON lo
    // richiama da solo in quel caso, e lo stream resterebbe bloccato in
    // silenzio per sempre. Per questo qui dentro c'è un while: continua a
    // leggere dall'upstream finché non ha davvero qualcosa da dare al
    // client (o finisce/errore/completamento).
    async pull(controller) {
      while (true) {
        let done, value;
        try {
          ({ done, value } = await upstreamReader.read());
        } catch (err) {
          sendDiagnostics();
          controller.error(err);
          return;
        }

        if (done) {
          sendDiagnostics();
          controller.enqueue(chunk({}, 'stop'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop(); // ultima riga forse incompleta: rimessa in coda per il prossimo giro

        let enqueuedSomething = false;

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const raw = trimmed.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;

          let event;
          try {
            event = JSON.parse(raw);
          } catch {
            continue; // frammento non ancora completo o riga non-JSON: ignorata
          }

          const type = event.type || '';
          seenEventTypes.add(type);
          if (type.includes('output_text.delta') && typeof event.delta === 'string') {
            emittedContent = true;
            controller.enqueue(chunk({ content: event.delta }));
            enqueuedSomething = true;
          } else if (type.includes('reasoning') && typeof event.delta === 'string') {
            reasoningSeen = true;
            emittedReasoning = true;
            controller.enqueue(chunk({ reasoning_content: event.delta }));
            enqueuedSomething = true;
          } else if (type.includes('completed') || type.includes('incomplete')) {
            sendDiagnostics();
            const responseObj = event.response && typeof event.response === 'object' ? event.response : {};
            if (!emittedContent || !emittedReasoning) {
              const msg = toChatCompletionsResponse(responseObj, model).ccJson.choices[0].message;
              if (!emittedContent && msg.content) controller.enqueue(chunk({ content: msg.content }));
              if (!emittedReasoning && msg.reasoning_content) controller.enqueue(chunk({ reasoning_content: msg.reasoning_content }));
            }
            controller.enqueue(chunk({}, mapResponsesFinishReason(responseObj), toChatUsage(responseObj.usage)));
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
            return;
          } else if (type.includes('failed') || type === 'error') {
            sendDiagnostics();
            upstreamReader.cancel().catch(() => {});
            const message = event.message
              || (event.error && event.error.message)
              || (event.response && event.response.error && event.response.error.message)
              || 'Errore dalla Responses API';
            controller.error(new Error(message));
            return;
          }
          // altri tipi di evento (response.created, response.output_item.added,
          // ...) non hanno un equivalente utile in Chat Completions: ignorati,
          // ma il loro "type" resta comunque in seenEventTypes per diagnostica.
        }

        if (enqueuedSomething) return; // il consumer ha ricevuto qualcosa: pull() può fermarsi qui
        // altrimenti questo chunk conteneva solo eventi ignorati (es. il
        // "response.created" iniziale): il while riparte e legge subito il
        // pezzo successivo dall'upstream, invece di lasciare il consumer
        // in attesa di un richiamo di pull() che non arriverebbe da solo.
      }
    },
    cancel(reason) {
      sendDiagnostics();
      upstreamReader.cancel(reason).catch(() => {});
    },
  });
}

// Fa la chiamata reale sulla Responses API (traducendo il body in
// ingresso) e restituisce un Response "travestito" da Chat Completions:
// stesso .ok/.status/.json()/.body di sempre, cosi' chi lo chiama
// (callBedrockSmart, poi l'handler) non deve saperne la differenza. In
// caso di errore la risposta passa cosi' com'e' (non tradotta): l'handler
// la inoltra comunque al client come JSON di errore.
async function fetchBedrockResponses(chatBody, headers, region, timeoutMs, signal) {
  const responsesBody = toResponsesRequestBody(chatBody);
  const url = bedrockResponsesUrl(region);
  const upstream = await fetchBedrock(responsesBody, headers, url, timeoutMs, signal);

  if (!upstream.ok) return upstream;

  if (chatBody.stream) {
    const debugInfo = {};
    const stream = createChatCompletionsSSEStream(upstream.body, chatBody.model, (info) => Object.assign(debugInfo, info));
    const wrapped = new Response(stream, { status: upstream.status, headers: { 'content-type': 'text/event-stream' } });
    // Oggetto popolato quando lo stream finisce di scorrere: l'handler lo
    // legge DOPO aver consumato tutto lo stream, quindi lo trova già pieno.
    wrapped._debugInfo = debugInfo;
    return wrapped;
  }

  const responsesJson = await withTimeout(upstream.json(), timeoutMs);
  const { ccJson, outputShape } = toChatCompletionsResponse(responsesJson, chatBody.model);
  const wrapped = new Response(JSON.stringify(ccJson), { status: upstream.status, headers: { 'content-type': 'application/json' } });
  if (outputShape) wrapped._debugInfo = { outputShape };
  return wrapped;
}

// Punto unico di chiamata usato da callBedrockSmart: sceglie se passare da
// Chat Completions (comportamento di sempre) o dalla traduzione Responses
// API sopra, a seconda di responsesMode.
async function fetchBedrockAny(chatBody, headers, route, responsesMode, timeoutMs, signal) {
  if (responsesMode) {
    return fetchBedrockResponses(chatBody, headers, route.region, timeoutMs, signal);
  }
  const url = bedrockUrl(route.region, route.prefix);
  return fetchBedrock(chatBody, headers, url, timeoutMs, signal);
}

// Sceglie regione+path+protocollo giusti per il modello richiesto (hint
// noti + cache) e chiama Bedrock. Se la risposta segnala routing/
// protocollo sbagliato, ritenta UNA volta con la correzione mirata a QUEL
// segnale (regione diversa se "isn't supported on this route", prefisso
// diverso se "is not enabled for this account", Responses API se "does
// not support .../chat/completions API" — vedi punto 12) e da quel
// momento ricorda la combinazione corretta: niente più doppie chiamate
// dopo la prima volta che un modello "nuovo" viene usato.
// Restituisce { response, url, region, prefix, responsesMode, corrected }
// invece della sola response: i campi extra servono solo per il log delle
// chiamate (vedi punto 11 in cima al file).
async function callBedrockSmart(body, headers, timeoutMs, signal) {
  const model = body.model || '';

  // Modelli solo-runtime (Kimi K3): endpoint diverso, niente auto-correzioni Mantle.
  if (isRuntimeModel(model)) {
    const url = bedrockRuntimeUrl(RUNTIME_REGION);
    const response = await fetchBedrock(body, headers, url, timeoutMs, signal);
    return { response, url, region: RUNTIME_REGION, prefix: false, responsesMode: false, corrected: false };
  }

  const initialRoute = resolveRoute(model);
  let route = { ...initialRoute };
  let responsesMode = usesResponsesApi(model);
  let corrected = false;
  let response = null;

  // Fino a 4 tentativi: a volte serve piu' di una correzione insieme (es.
  // regione E prefisso /openai/, oppure prefisso E passaggio a Responses
  // API). Ogni combinazione viene provata una sola volta.
  const tried = new Set();
  for (let attempt = 0; attempt < 4; attempt++) {
    const key = `${route.region}|${route.prefix ? 'o' : ''}|${responsesMode ? 'r' : 'c'}`;
    if (tried.has(key)) break;
    tried.add(key);

    response = await fetchBedrockAny(body, headers, route, responsesMode, timeoutMs, signal);
    if (response.ok) break;

    const errorText = await response.clone().text().catch(() => '');
    let next = null;
    if (!responsesMode && isResponsesOnlyError(errorText)) {
      next = { region: route.region, prefix: route.prefix, responsesMode: true };
    } else if (isRegionRoutingError(errorText) && route.region !== FALLBACK_REGION) {
      next = { region: FALLBACK_REGION, prefix: route.prefix, responsesMode };
    } else if (!responsesMode && isPrefixRoutingError(errorText)) {
      next = { region: route.region, prefix: !route.prefix, responsesMode: false };
    }
    if (!next) break;
    route = { region: next.region, prefix: next.prefix };
    responsesMode = next.responsesMode;
    corrected = true;
  }

  // Ricorda solo cio' che ha funzionato davvero.
  if (response && response.ok) {
    if (route.region !== initialRoute.region || route.prefix !== initialRoute.prefix) {
      routeCache.set(model, { ...route });
    }
    if (responsesMode) responsesModeCache.add(model);
  }

  const url = responsesMode
    ? bedrockResponsesUrl(route.region)
    : bedrockUrl(route.region, route.prefix);

  return { response, url, region: route.region, prefix: route.prefix, responsesMode, corrected };
}

// Chiamata Freepi (Chat Completions standard): un solo endpoint, nessun
// routing regionale. Se un modello ha "risposto male" per un parametro
// (400/422), l'handler gestisce il downgrade del reasoning.
async function callFreepi(body, headers, timeoutMs, signal) {
  const response = await postJson(FREEPI_CHAT_URL, body, headers, timeoutMs, signal);
  return { response, url: FREEPI_CHAT_URL };
}

// Helper di risposta sicura: non lancia mai se il client si e' gia'
// disconnesso o se gli header sono gia' stati mandati (caso tipico:
// eccezione a meta' stream dopo un 200). Restituisce false se non ha potuto
// mandare nulla (il chiamante decide se loggare come "client disconnected").
function respondJsonSafely(res, status, payload) {
  if (res.headersSent || res.writableEnded || res.destroyed) return false;
  try {
    res.status(status).json(payload);
    return true;
  } catch {
    return false;
  }
}

async function handler(req, res) {
  // --- CORS (per Janitor / SillyTavern / Lorebally) ---
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Max-Age', '86400');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    // GET senza "?log": stato del proxy, come prima. Con "?log" / "?log=json":
    // la pagina di log delle ultime chiamate (vedi punto 11 in cima al file).
    return handleStatusOrLog(req, res);
  }

  // --- Protezione opzionale anti-abuso: si attiva SOLO se imposti
  // PROXY_ACCESS_KEY su Vercel. Se non la imposti, nessun cambiamento. ---
  if (process.env.PROXY_ACCESS_KEY) {
    const provided = req.headers['x-proxy-key'];
    if (provided !== process.env.PROXY_ACCESS_KEY) {
      return res.status(401).json({ error: 'Non autorizzato: header x-proxy-key mancante o errato.' });
    }
  }

  // Accumula le informazioni per la voce di log di questa richiesta; viene
  // scritta con pushLog() su ogni percorso di uscita (successo, errore,
  // eccezione) cosi' compare sempre, non solo quando tutto va bene.
  let logEntry = null;

  // Annulla la chiamata upstream se il client chiude la connessione.
  // IMPORTANTE: si ascolta "close" su RES, non su REQ: in Node 16+ req
  // emette "close" appena finito di leggere il body, cioe' prima ancora che
  // la risposta parta, e il vecchio codice avrebbe cancellato lo stream
  // all'istante. res "close" con writableEnded=false = client sparito.
  const clientAbort = new AbortController();
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      clientAbort.abort();
    }
  });

  try {
    let body = req.body;

    if (Buffer.isBuffer(body)) body = body.toString('utf8');
    // Se il body viene ricevuto come stringa, fai il parse in JSON
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        logEntry = { model: '(body non valido)', ok: false, httpStatus: 400, stream: false, error: 'Body JSON non valido' };
        res.status(400).json({ error: 'Body JSON non valido.' });
        await pushLog(logEntry);
        return;
      }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      logEntry = { provider: 'unknown', model: '(non specificato)', ok: false, httpStatus: 400, stream: false, error: 'Body mancante o non valido' };
      res.status(400).json({ error: 'Body mancante o non valido.' });
      await pushLog(logEntry);
      return;
    }
    if (!body.model || typeof body.model !== 'string' || !body.model.trim()) {
      logEntry = { provider: 'unknown', model: '(modello non specificato)', ok: false, httpStatus: 400, stream: false, error: 'Campo "model" mancante' };
      res.status(400).json({
        error: 'Campo "model" mancante. Es.: "deepseek-v4.1-flash" (Freepi) oppure "openai.gpt-5.4" (Bedrock).',
      });
      await pushLog(logEntry);
      return;
    }

    // Decidi il provider dal nome modello: nomi Freepi come su Freepi
    // ("deepseek-v4.1-flash") -> Freepi; id vendor Bedrock ("openai.gpt-5.4",
    // "xai.grok-4.6", ...) -> Bedrock. "freepi/..." o "bedrock/..." forzano.
    const route = classifyModel(body.model);
    body.model = route.model;
    const provider = route.freepi ? 'freepi' : 'bedrock';
    const model = body.model || '(modello non specificato)';

    // Es. il client manda solo "/model" o "freepi/" senza il nome: meglio un
    // 400 chiaro che una chiamata upstream destinata a fallire.
    if (!route.model) {
      logEntry = { provider, model: '(modello non specificato)', ok: false, httpStatus: 400, stream: Boolean(body.stream), error: 'Nome modello mancante dopo "/model" o il prefisso' };
      res.status(400).json({
        error: 'Nome modello mancante. Scrivi "/model deepseek-v4.1-flash" oppure semplicemente "deepseek-v4.1-flash".',
      });
      await pushLog(logEntry);
      return;
    }

    if (route.freepi) prepareBodyForFreepi(body);
    else prepareBodyForRuntime(body);

    // Livello di reasoning scelto al volo per Freepi, per prove veloci senza
    // ridistribuire: ?effort=high nella URL (base URL di Janitor) oppure header
    // x-reasoning-effort. Valore accettato: una sola parola di lettere (max 16).
    const rawEffort = (req.query && typeof req.query.effort === 'string' ? req.query.effort : '')
      || (typeof req.headers['x-reasoning-effort'] === 'string' ? req.headers['x-reasoning-effort'] : '');
    const requestedEffort = /^[a-z]{1,16}$/i.test(String(rawEffort).trim())
      ? String(rawEffort).trim().toLowerCase()
      : undefined;

    // Iniezione dinamica del thinking/reasoning, con copia di sicurezza per il retry
    const { originalBody, wasModified } = applyMaxThinking(body, provider, requestedEffort);

    logEntry = {
      provider,
      model,
      stream: Boolean(body.stream),
      reasoningSkipped: !wasModified,
      usedOverride: Boolean(findOverride(model, provider)),
      reasoningEffort: (wasModified && typeof body.reasoning_effort === 'string') ? body.reasoning_effort : undefined,
      effortFromQuery: requestedEffort ? true : undefined,
      usedFallbackWithoutReasoning: false,
    };

    // Header verso Bedrock: copia del client, ripulita. Niente cookie,
    // x-proxy-key o header del proxy; niente accept-encoding (cosi' upstream
    // non comprime e i byte SSE possono essere inoltrati senza decomprimere).
    const DROP_HEADERS = new Set([
      'host', 'content-length', 'accept-encoding', 'connection', 'keep-alive',
      'transfer-encoding', 'upgrade', 'cookie', 'x-proxy-key', 'origin',
      'referer', 'te', 'trailer', 'proxy-authorization', 'proxy-connection',
    ]);
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const k = key.toLowerCase();
      if (DROP_HEADERS.has(k) || k.startsWith('x-forwarded-') || k === 'forwarded') continue;
      headers[k] = value;
    }
    headers['content-type'] = 'application/json';
    headers['accept'] = body.stream ? 'text/event-stream' : 'application/json';
    headers['accept-encoding'] = 'identity';

    let attempt;

    if (route.freepi) {
      const fheaders = freepiHeaders(req, Boolean(body.stream));
      if (!fheaders) {
        logEntry.httpStatus = 401;
        logEntry.error = 'Chiave Freepi mancante';
        respondJsonSafely(res, 401, {
          error: 'Chiave Freepi mancante: imposta FREEPI_API_KEY su Vercel (consigliato) oppure inserisci la chiave Freepi nel campo API key dell\'app.',
        });
        await pushLog(logEntry);
        return;
      }

      attempt = await callFreepi(body, fheaders, FETCH_TIMEOUT_MS, clientAbort.signal);

      // Retry dinamico per Freepi: se l'API rifiuta il parametro reasoning
      // (solo 400/422 o 5xx che lo citano), si riprova senza, invece di far
      // fallire la chat. Il livello inviato è già il massimo valido ("high").
      if (!attempt.response.ok && wasModified) {
        const status = attempt.response.status;
        const errorText = await attempt.response.clone().text().catch(() => '');
        if (shouldRetryWithoutReasoning(status, errorText)) {
          attempt = await callFreepi(originalBody, fheaders, FETCH_TIMEOUT_MS, clientAbort.signal);
          logEntry.usedFallbackWithoutReasoning = true;
        }
      }
    } else {
      // Iniezione opzionale della chiave lato server (vedi commento in testa al file)
      if (process.env.BEDROCK_API_KEY) {
        headers['authorization'] = `Bearer ${envApiKey('BEDROCK_API_KEY')}`;
      }

      // --- Chiamata a Bedrock: sceglie da sola il path /openai/ o normale,
      // con timeout per non restare appesi fino al limite hard di Vercel ---
      attempt = await callBedrockSmart(body, headers, FETCH_TIMEOUT_MS, clientAbort.signal);

      // --- Retry dinamico: se il modello ha rifiutato i parametri di
      // reasoning appena aggiunti (solo 400/422 o 5xx che citano il
      // reasoning), ritenta UNA volta senza, invece di bloccare la chat. ---
      if (!attempt.response.ok && wasModified) {
        const status = attempt.response.status;
        const errorText = await attempt.response.clone().text().catch(() => '');
        if (shouldRetryWithoutReasoning(status, errorText)) {
          attempt = await callBedrockSmart(originalBody, headers, FETCH_TIMEOUT_MS, clientAbort.signal);
          logEntry.usedFallbackWithoutReasoning = true;
        }
      }
    }

    logEntry.url = attempt.url;
    logEntry.region = attempt.region;
    logEntry.openAIPrefix = attempt.prefix;
    logEntry.responsesMode = attempt.responsesMode;
    logEntry.routeAutoCorrected = attempt.corrected;
    logEntry.httpStatus = attempt.response.status;
    logEntry.ok = attempt.response.ok;
    // "Compatibile con il reasoning" nella pratica = i parametri erano nella
    // richiesta mandata E l'upstream l'ha accettata (nessun retry, nessun errore).
    logEntry.reasoningAccepted = wasModified && !logEntry.usedFallbackWithoutReasoning && attempt.response.ok;

    // Se l'upstream restituisce ancora un errore, restituisci il JSON di errore
    if (!attempt.response.ok) {
      const errorData = await withTimeout(
        attempt.response.json().catch(() => ({ error: 'Errore risposta upstream' })),
        FETCH_TIMEOUT_MS,
      ).catch(() => ({ error: 'Errore risposta upstream' }));
      logEntry.error = (errorData && (errorData.error?.message || errorData.error)) || 'Errore sconosciuto';
      logEntry.reasoningDetected = false;
      respondJsonSafely(res, attempt.response.status, errorData);
      await pushLog(logEntry);
      return;
    }

    // GESTIONE STREAMING (se il client richiede stream: true)
    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.status(attempt.response.status);

      const reader = attempt.response.body.getReader();

      // Rilevazione "sta ragionando" in streaming: senza fare il parse
      // completo di ogni evento SSE (costoso e fragile su frammenti a
      // metà), cerca la comparsa del campo "reasoning_content" (o
      // "reasoning_text"/"reasoning") nel testo grezzo dei chunk e ne
      // accumula un'anteprima, senza toccare i byte che vengono comunque
      // inoltrati al client invariati.
      const decoder = new TextDecoder();
      const reasoningRe = /"(?:reasoning_content|reasoning_text|reasoning)"\s*:\s*"((?:\\.|[^"\\])*)"/g;
      let reasoningDetected = false;
      let reasoningPreview = '';
      let logged = false;
      let finalizeLogPromise = Promise.resolve();

      const finalizeLog = (note) => {
        if (logged) return finalizeLogPromise;
        logged = true;
        logEntry.reasoningDetected = reasoningDetected;
        if (reasoningPreview) logEntry.reasoningPreview = reasoningPreview;
        if (note) logEntry.note = note;
        // Solo quando NON abbiamo rilevato reasoning: la forma degli eventi
        // visti (mai il contenuto) aiuta a capire se il modello lo manda con
        // un nome di evento diverso da quello che riconosciamo (vedi punto 14).
        if (!reasoningDetected && attempt.response._debugInfo) {
          logEntry.debugInfo = attempt.response._debugInfo;
        }
        finalizeLogPromise = pushLog(logEntry);
        return finalizeLogPromise;
      };

      // Se il client chiude la connessione (utente cambia chat, riprova,
      // ecc.), interrompi anche la lettura upstream invece di continuare a
      // generare token che nessuno riceverà. Il controller globale
      // (clientAbort) annulla il fetch; qui cancelliamo anche il reader.
      const onClose = () => {
        if (res.writableEnded) return;
        reader.cancel().catch(() => {});
        finalizeLog('connessione chiusa dal client durante lo stream').catch(() => {});
      };
      res.on('close', onClose);

      while (true) {
        let chunk;
        try {
          chunk = await idleRead(reader, FETCH_TIMEOUT_MS);
        } catch (readErr) {
          if (clientClosed || res.destroyed) break; // client sparito: niente da mandare
          // Errore upstream a meta' stream: gli header sono gia' stati
          // mandati (status 200), quindi NON si puo' rispondere con un JSON:
          // il vecchio codice finiva in catch e lanciava ERR_HTTP_HEADERS_SENT.
          // Segnaliamo l'errore dentro lo stream SSE e chiudiamo pulito.
          const isIdle = readErr && readErr.code === 'UPSTREAM_IDLE_TIMEOUT';
          const message = isIdle
            ? 'Timeout inattivo: il modello non manda più dati.'
            : (readErr && readErr.message) || 'Errore durante lo stream upstream.';
          logEntry.error = message;
          logEntry.exception = true;
          if (!res.writableEnded && !res.destroyed) {
            try {
              res.write(`data: ${JSON.stringify({ error: { message, type: isIdle ? 'timeout' : 'upstream_error' } })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } catch {}
          }
          await finalizeLog(`errore stream: ${message}`).catch(() => {});
          res.off('close', onClose);
          return;
        }
        if (chunk.done) break;
        if (clientClosed || res.destroyed) break;

        // Backpressure: se il client e' lento, aspetta il drain invece di
        // accumulare tutto in memoria.
        const canContinue = res.write(chunk.value);
        if (!canContinue) {
          await new Promise((resolve) => {
            const onDone = () => {
              res.off('drain', onDone);
              res.off('close', onDone);
              resolve();
            };
            res.once('drain', onDone);
            res.once('close', onDone);
          });
        }
        if (clientClosed || res.destroyed) break;

        if (reasoningPreview.length < REASONING_PREVIEW_CHARS) {
          const chunkText = decoder.decode(chunk.value, { stream: true });
          reasoningRe.lastIndex = 0;
          let m;
          while ((m = reasoningRe.exec(chunkText)) && reasoningPreview.length < REASONING_PREVIEW_CHARS) {
            reasoningDetected = true;
            try {
              reasoningPreview += JSON.parse(`"${m[1]}"`); // decodifica gli escape JSON (\n, \", ecc.)
            } catch {
              reasoningPreview += m[1];
            }
          }
        }
      }

      res.off('close', onClose);
      if (clientClosed || res.destroyed) {
        await finalizeLog('connessione chiusa dal client durante lo stream').catch(() => {});
        return;
      }
      res.end(); // segnale di fine stream al client, subito
      await finalizeLog(); // poi salva il log (anche su Redis se collegato)
      return;
    }

    // GESTIONE RISPOSTA NORMALE (senza streaming)
    const data = await withTimeout(attempt.response.json(), FETCH_TIMEOUT_MS);
    const reasoningText = getReasoningText(data?.choices?.[0]?.message);
    logEntry.reasoningDetected = Boolean(reasoningText && reasoningText.trim());
    if (reasoningText) logEntry.reasoningPreview = reasoningText.slice(0, REASONING_PREVIEW_CHARS);
    const reasoningTokens = getReasoningTokenCount(data?.usage);
    if (reasoningTokens != null) logEntry.reasoningTokens = reasoningTokens;
    if (!logEntry.reasoningDetected) {
      if (provider === 'freepi') logEntry.debugInfo = describeChatResponse(data);
      else if (attempt.response._debugInfo) logEntry.debugInfo = attempt.response._debugInfo;
    }
    respondJsonSafely(res, attempt.response.status, data);
    await pushLog(logEntry);
    return;

  } catch (err) {
    const errCode = err && err.code;
    const clientGone = clientClosed || res.destroyed;
    const timedOut = !clientGone && (
      errCode === 'UPSTREAM_IDLE_TIMEOUT'
      || errCode === 'ABORT_ERR'
      || (err && (err.name === 'AbortError' || err.name === 'TimeoutError'))
    );
    const message = timedOut
      ? 'Timeout nella richiesta upstream.'
      : ((err && err.message) || 'Errore sconosciuto');

    if (logEntry) {
      logEntry.error = message;
      logEntry.exception = true;
      if (clientGone) logEntry.note = 'connessione chiusa dal client';
      else if (!res.headersSent) logEntry.httpStatus = timedOut ? 504 : 500;
    }

    if (!clientGone) {
      if (res.headersSent) {
        // Streaming gia' iniziato (200 mandato): chiudi lo stream SSE in modo
        // pulito invece di tentare un JSON, che lancerebbe ERR_HTTP_HEADERS_SENT.
        const isSse = String(res.getHeader('content-type') || '').includes('text/event-stream');
        try {
          if (!res.writableEnded) {
            if (isSse) {
              res.write(`data: ${JSON.stringify({ error: { message, type: timedOut ? 'timeout' : 'proxy_error' } })}\n\n`);
              res.write('data: [DONE]\n\n');
            }
            res.end();
          }
        } catch {}
      } else {
        respondJsonSafely(res, timedOut ? 504 : 500, { error: message });
      }
    }
    if (logEntry) await pushLog(logEntry);
    return;
  }
}

module.exports = handler;
module.exports.config = config;
