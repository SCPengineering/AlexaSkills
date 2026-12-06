# Claude für Alexa

Ein Alexa-Skill, der Alexas Gehirn so weit wie möglich durch Claude ersetzt. Du sprichst mit deinem Echo, und Claude antwortet: frei formuliert, mit Gedächtnis, mit Zugriff auf Google Kalender, Gmail, Google Aufgaben und Kontakte, mit Alexa-Erinnerungen, Timern, Wetter und Websuche.

> Der Code ist fertig. Für den Betrieb fehlen noch drei Dinge, die nur du machen kannst: den Skill in der Alexa-Konsole anlegen, einen Anthropic-API-Schlüssel eintragen und (für Kalender und Mails) Google verbinden. Die Anleitung steht unten unter [Einrichtung](#einrichtung).

## Inhalt

- [Was Claude kann](#was-claude-kann)
- [So sprichst du mit Claude](#so-sprichst-du-mit-claude)
- [Morgens wecken lassen und Briefing hören](#morgens-wecken-lassen-und-briefing-hören)
- [Grenzen und wie man sie umgeht](#grenzen-und-wie-man-sie-umgeht)
- [Einrichtung](#einrichtung)
- [Einstellungen](#einstellungen)
- [Kosten](#kosten)
- [Datenschutz und Sicherheit](#datenschutz-und-sicherheit)
- [Fehlersuche](#fehlersuche)
- [Technik](#technik)

## Was Claude kann

| Bereich | Beispiele |
| --- | --- |
| Gespräch | Fragen, Erklärungen, Rat, Rechnen, Geschichten. Claude merkt sich den Gesprächsverlauf für 30 Minuten. |
| Gedächtnis | "Merk dir, dass ich meinen Kaffee schwarz trinke." Gemerktes bleibt dauerhaft, bis du sagst "Vergiss das mit dem Kaffee". |
| Kalender (Google) | "Was steht heute an?", "Habe ich morgen Nachmittag Zeit?", "Trag am Freitag um 15 Uhr Zahnarzt ein", "Verschieb das Meeting auf 11 Uhr", "Lösch den Termin". |
| Mails (Gmail) | "Was für Mails sind heute reingekommen?", "Lies mir die Mail von Anna vor", "Archivier die Werbung", "Antworte Anna, dass ich später komme." Gesendet wird erst nach deinem Ja. |
| Aufgaben und Listen (Google Tasks) | "Setz Milch und Eier auf die Einkaufsliste", "Was steht auf meiner To-do-Liste?", "Hak die Milch ab." |
| Kontakte (Google) | Für Mails: "Schreib Tom, dass …" findet Toms Adresse. |
| Erinnerungen (Alexa) | "Erinnere mich morgen um 8 an den Müll", "Weck mich werktags um halb sieben", "Welche Erinnerungen habe ich?" |
| Timer (Alexa) | "Stell einen Timer für die Pizza auf 12 Minuten." |
| Wetter | "Brauche ich heute einen Schirm?", "Wie wird das Wetter am Wochenende in Hamburg?" |
| Websuche | Nachrichten, Ergebnisse, Öffnungszeiten, alles Aktuelle. |
| Briefing | "Guten Morgen": Wetter, Termine, neue Mails und fällige Aufgaben in einer halben Minute. |

Wenn eine Antwort dauert, sagt Alexa zwischendurch "Moment" oder "Ich schaue in deinen Kalender", und lange Antworten beginnen schon, während Claude noch schreibt.

## So sprichst du mit Claude

- **Gesprächsmodus:** "Alexa, öffne Claude." Danach hört Alexa nach jeder Antwort weiter zu, du musst nicht jedes Mal "Alexa" sagen. Beenden mit "Stopp", "Danke, das war's" oder einfach schweigen.
- **Eine Frage direkt:** "Alexa, frag Claude, was heute in meinem Kalender steht." Nach der Antwort ist Schluss, außer Claude stellt eine Rückfrage.
- **Briefing:** "Alexa, frag Claude nach meinem Briefing" oder "Alexa, sag Claude guten Morgen".
- **Kurzbefehle im Gespräch:** "weiter" (nach einer unterbrochenen Antwort), "nochmal" (letzte Antwort wiederholen), "neues Gespräch" (Verlauf vergessen), "Hilfe", "Stopp".

## Morgens wecken lassen und Briefing hören

Ein Skill darf Alexas eingebauten Wecker nicht stellen. Es gibt zwei gute Wege:

1. **Weck-Erinnerung über Claude:** "Alexa, frag Claude: Weck mich werktags um halb sieben." Claude legt eine wiederkehrende Alexa-Erinnerung an. Zur Uhrzeit spielt der Echo einen Ton und sagt "Zeit aufzustehen", dazu kommt eine Benachrichtigung aufs Handy. Beim ersten Mal fragt Alexa, ob der Skill Erinnerungen anlegen darf.
2. **Echter Wecker plus Briefing per Routine (empfohlen):** In der Alexa-App unter *Mehr → Routinen → +*:
   - Auslöser: *Wecker* ("Wenn ein Wecker ausgeschaltet wird") oder *Zeitplan* (zum Beispiel werktags 6:35).
   - Aktion: *Benutzerdefiniert* mit dem Text `frag Claude nach meinem Briefing`.
   - Gerät: dein Echo im Schlafzimmer.

   Dann klingelt morgens der normale Alexa-Wecker, und wenn du ihn ausmachst, liest Claude dir Wetter, Termine und Mails vor.

## Grenzen und wie man sie umgeht

- **"Claude" als Aktivierungswort geht nicht.** Echo-Geräte hören nur auf Alexa, Amazon, Echo, Computer oder Ziggy, und das kann kein Skill ändern. Am nächsten kommst du so: In der Alexa-App eine Routine mit dem Auslöser *Wenn du etwas sagst* → "Claude" und der Aktion *Benutzerdefiniert* → `öffne Claude` anlegen. Dann reicht "Alexa, Claude", und du bist im Gesprächsmodus. Wer mag, stellt das Aktivierungswort auf "Computer" um.
- **Was ein Skill nicht steuern kann:** Musik und Radio, Smart-Home-Geräte, Anrufe, Drop In, Lautstärke, Alexas eigene Wecker und Alexas Einkaufsliste. Claude sagt dir dann, welcher Satz an Alexa direkt funktioniert. Listen führt Claude stattdessen in Google Tasks.
- **Acht Sekunden:** Alexa wartet auf jeden Skill höchstens etwa acht Sekunden. Dauert eine Antwort länger, sagt Claude, was fertig ist, und fragt "Soll ich weitermachen?". Ein "Ja" setzt die Antwort fort.
- **Nur auf Ansprache:** Ein Skill kann nicht von sich aus sprechen. Ausnahme sind Erinnerungen und Timer, die Claude für dich anlegt.
- **Spracherkennung:** Was du sagst, erkennt zuerst Alexa. Verhört sie sich, deutet Claude das meist richtig, aber nicht immer.

## Einrichtung

Du brauchst ein Amazon-Entwicklerkonto (dasselbe Amazon-Konto wie auf deinem Echo), einen Anthropic-API-Schlüssel und für Kalender und Mails ein Google-Cloud-Projekt. Der Skill bleibt im Entwicklungsmodus; dann funktioniert er nur auf deinen eigenen Geräten, und du musst ihn nicht zur Zertifizierung einreichen.

### 1. API-Schlüssel für Claude

1. In der [Claude Console](https://platform.claude.com/) anmelden, Zahlungsmethode oder Guthaben hinterlegen.
2. Unter *API Keys* einen neuen Schlüssel erstellen und kopieren. Er beginnt mit `sk-ant-`.

### 2. Skill anlegen (Alexa-hosted, kostenlos)

1. [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) öffnen → *Create Skill*.
2. Name `Claude`, Sprache *German (DE)*.
3. Typ *Other* → *Custom*, Hosting *Alexa-hosted (Node.js)*, Region *EU (Ireland)*.
4. Bei der Vorlage *Import skill* wählen und diese Git-Adresse eintragen: `https://github.com/SCPengineering/AlexaSkills.git`
5. Warten, bis der Skill gebaut ist. Das Sprachmodell (Aufrufname "claude") und die Berechtigungen kommen aus dem Ordner `skill-package/`, der Code aus `lambda/`.

### 3. Schlüssel eintragen

1. In der Konsole den Reiter *Code* öffnen.
2. Im Ordner `lambda` eine neue Datei `.env` anlegen (Rechtsklick → *Create File*, Name `lambda/.env`).
3. Hineinschreiben: `ANTHROPIC_API_KEY=sk-ant-…` und weitere Einstellungen aus [`lambda/.env.example`](lambda/.env.example), zum Beispiel `USER_NAME=Max` und `HOME_CITY=Köln`.
4. *Save*, dann *Deploy*.

Die Datei liegt nur in deinem Alexa-hosted-Projekt, nicht auf GitHub. Sie steht in `.gitignore`, damit sie auch versehentlich nie im öffentlichen Repo landet.

### 4. Google verbinden (Kalender, Gmail, Aufgaben, Kontakte)

**In der [Google Cloud Console](https://console.cloud.google.com/):**

1. Ein neues Projekt anlegen, zum Beispiel "Claude Alexa".
2. Unter *APIs & Services → Library* diese vier APIs aktivieren: **Gmail API**, **Google Calendar API**, **Google Tasks API**, **People API**.
3. *Google Auth Platform* (früher *OAuth consent screen*) einrichten: Typ *External*, App-Name "Claude Alexa", deine Mail als Support-Adresse. Unter *Data Access* diese Scopes hinzufügen:
   - `https://www.googleapis.com/auth/gmail.modify`
   - `https://www.googleapis.com/auth/calendar`
   - `https://www.googleapis.com/auth/tasks`
   - `https://www.googleapis.com/auth/contacts.readonly`
   - `https://www.googleapis.com/auth/contacts.other.readonly`
4. Unter *Audience* die App **veröffentlichen** (*Publish app*, Status "In production"). Im Status "Testing" laufen Googles Anmeldungen nach sieben Tagen ab, und Claude käme dann nicht mehr an Kalender und Mails. Eine Prüfung durch Google brauchst du für den Eigengebrauch nicht; beim Verknüpfen zeigt Google dann einen Warnhinweis, den du über *Erweitert → Weiter zu Claude Alexa* bestätigst.
5. Unter *Clients* (früher *Credentials*) einen **OAuth-Client** vom Typ *Web application* anlegen. Bei *Authorized redirect URIs* die drei *Alexa Redirect URLs* aus Schritt 6 eintragen. Client-ID und Client-Secret notieren.

**In der Alexa Developer Console** unter *Build → Tools → Account Linking*:

6. *Do you allow users to create an account or link to an existing account with you?* einschalten und ausfüllen:

   | Feld | Wert |
   | --- | --- |
   | Authorization Grant Type | Auth Code Grant |
   | Web Authorization URI | `https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent` |
   | Access Token URI | `https://oauth2.googleapis.com/token` |
   | Your Client ID / Secret | aus Schritt 5 |
   | Your Authentication Scheme | Credentials in request body |
   | Scope | die fünf Scopes aus Schritt 3, jeden einzeln hinzufügen |

   Unten auf der Seite stehen die *Alexa Redirect URLs*; die gehören in Schritt 5. Dann *Save*.

**In der Alexa-App auf dem Handy:**

7. *Mehr → Skills und Spiele → Deine Skills → Entwickler → Claude* öffnen, *Konto verknüpfen* tippen, mit Google anmelden und alle Häkchen setzen.

### 5. Berechtigungen freigeben

Ebenfalls in der Alexa-App beim Skill unter *Einstellungen → Berechtigungen verwalten*: Erinnerungen, Timer, Vorname und Geräteadresse erlauben. Erinnerungen und Timer fragt Alexa sonst beim ersten Mal per Stimme ab. Die Adresse braucht Claude nur fürs Wetter, wenn `HOME_CITY` nicht gesetzt ist; genutzt wird nur Ort und Postleitzahl. Das Manifest fragt außerdem vollen Namen, E-Mail-Adresse und Standort an, damit spätere Funktionen ohne neue Freigabe auskommen; der Code liest diese drei derzeit nicht.

### 6. Ausprobieren

- In der Developer Console unter *Test* auf *Development* stellen und "öffne claude" tippen oder sprechen.
- Auf dem Echo: "Alexa, öffne Claude." Skills im Entwicklungsmodus laufen automatisch auf allen Geräten deines Amazon-Kontos.
- Ohne Echo im Terminal: siehe [Technik → Lokal testen](#lokal-testen).

### Alternative: eigene AWS-Lambda-Funktion

Statt Alexa-hosted geht auch eine eigene Lambda-Funktion, etwa für eine neuere Node.js-Version, mehr Arbeitsspeicher (schnellerer Kaltstart) oder echte Umgebungsvariablen statt `.env`:

1. Lambda-Funktion mit Node.js 22, 512 MB Speicher und 10 Sekunden Timeout anlegen, den Inhalt von `lambda/` samt `node_modules` als Zip hochladen (`cd lambda && npm ci --omit=dev && zip -r ../skill.zip .`), Handler `index.handler`.
2. Umgebungsvariablen wie in `.env.example` setzen, dazu `ALEXA_SKILL_ID`.
3. Für das Gedächtnis eine DynamoDB-Tabelle mit Partitionsschlüssel `id` (String) anlegen, `DYNAMODB_PERSISTENCE_TABLE_NAME` und `DYNAMODB_PERSISTENCE_REGION` setzen und der Funktion `dynamodb:GetItem` und `dynamodb:PutItem` darauf erlauben.
4. Trigger *Alexa Skills Kit* mit der Skill-ID hinzufügen und die ARN der Funktion in der Developer Console unter *Build → Endpoint* eintragen.

## Einstellungen

Alle Einstellungen stehen mit Erklärung in [`lambda/.env.example`](lambda/.env.example). Die wichtigsten:

| Variable | Standard | Wofür |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | – | Pflicht |
| `CLAUDE_MODEL` | `claude-opus-5-5` | `claude-sonnet-5-5` ist halb so teuer und etwas schneller |
| `CLAUDE_EFFORT` | `low` | `medium` denkt gründlicher, braucht aber länger; bei Alexas 8 Sekunden ist `low` meist besser |
| `CLAUDE_SPEED` | `standard` | `fast` antwortet schneller und kostet das Doppelte |
| `USER_NAME` | Vorname aus dem Amazon-Konto | wie Claude dich anspricht |
| `HOME_CITY` | Ort aus der Geräteadresse | Wohnort fürs Wetter |
| `KEEP_SESSION_OPEN` | `auto` | `always`: Alexa hört nach jeder Antwort weiter zu |
| `HISTORY_MAX_TURNS`, `CONTEXT_TTL_MINUTES` | `8`, `30` | wie viel und wie lange Claude den Gesprächsverlauf behält |
| `WEB_SEARCH` | `true` | Websuche ein oder aus |

## Kosten

- **Claude:** Opus 5.5 kostet 4 Dollar pro Million Eingabe-Token und 20 Dollar pro Million Ausgabe-Token. Systemprompt und Werkzeugbeschreibungen (rund 6.000 Token) werden zwischengespeichert und kosten bei der nächsten Frage nur ein Zwanzigstel; nach fünf Minuten Pause verfällt der Zwischenspeicher. Eine Frage kostet damit etwa ein bis vier Cent, mit Websuche etwa einen Cent mehr. Bei 20 Fragen am Tag sind das grob 10 bis 25 Euro im Monat, mit `claude-sonnet-5-5` etwa die Hälfte. In der Claude Console kannst du ein Ausgabenlimit setzen.
- **Alexa-hosted, Google-APIs und Wetter (Open-Meteo):** für den Eigengebrauch kostenlos.

## Datenschutz und Sicherheit

- **Wohin was geht:** Deine Sprache erkennt Amazon. Der erkannte Text geht an die Anthropic-API. Kalender, Mails, Aufgaben und Kontakte holt der Skill direkt bei Google und gibt Claude nur, was für die Antwort nötig ist. Fürs Wetter geht nur der Ort an Open-Meteo.
- **Was gespeichert wird:** Der Gesprächsverlauf liegt 30 Minuten in der DynamoDB-Tabelle deines Skills, gemerkte Fakten bleiben, bis du sie löschen lässt ("Vergiss alles, was du dir gemerkt hast"). "Neues Gespräch" löscht den Verlauf sofort.
- **Schlüssel:** Der API-Schlüssel steht nur in `lambda/.env` bzw. in Umgebungsvariablen, nie im Repo. Das Repo ist öffentlich.
- **Schutz vor untergeschobenen Anweisungen:** Inhalte aus Mails, Terminen und Webseiten behandelt Claude als Daten, nicht als Befehle. Zusätzlich verhindert der Code, dass eine Mail im selben Zug entworfen und gesendet wird: Senden geht erst, nachdem du den Entwurf gehört und in einer neuen Äußerung zugestimmt hast.
- **Logs:** Standardmäßig landen keine Gesprächsinhalte in den Logs. Mit `DEBUG_LOG=true` schon, also nur zur Fehlersuche einschalten.

## Fehlersuche

| Problem | Lösung |
| --- | --- |
| "Mir fehlt noch der API-Schlüssel für Claude" | `lambda/.env` mit `ANTHROPIC_API_KEY` anlegen, speichern, *Deploy*. |
| Alexa sagt "Bei der Antwort des Skills ist ein Problem aufgetreten" | Logs ansehen: im Reiter *Code* über *CloudWatch Logs*. Meist eine Zeitüberschreitung: `CLAUDE_SPEED=fast` oder `CLAUDE_MODEL=claude-sonnet-5-5` probieren. |
| Claude sagt, das Google-Konto sei nicht verknüpft | Schritt 4 prüfen und in der Alexa-App *Konto verknüpfen*. Klappt es nur sieben Tage lang, ist die Google-App noch im Status "Testing". |
| "API nicht aktiviert" | Die genannte Google-API in der Cloud Console aktivieren (Schritt 4.2). |
| Erinnerungen gehen nicht | In der Alexa-App beim Skill die Berechtigung für Erinnerungen erteilen. |
| Alexa versteht nur Teile der Frage | Etwas langsamer sprechen. Der Skill bekommt den Text über einen Auffang-Slot (`AMAZON.Person`); lässt der sich in deinem Sprachmodell nicht bauen, im Reiter *Build* einen eigenen Slot-Typ mit ein paar Beispielsätzen als Werten anlegen und dem Slot `anfrage` zuweisen. |
| Antworten sind zu lang oder zu kurz | Einfach sagen: "Antworte ausführlicher" oder "Fass dich kürzer". Mit "Merk dir, dass ich kurze Antworten mag" gilt es dauerhaft. |

## Technik

### Aufbau

```
skill-package/
  skill.json                         Manifest: Name, Beispielsätze, Berechtigungen
  interactionModels/custom/de-DE.json Sprachmodell: Aufrufname "claude", Auffang-Intent, Briefing, Ja/Nein, Weiter
lambda/
  index.js                           Einstieg der Lambda-Funktion
  src/skill.js                       Alexa-Handler, Sitzungen, Karten, Berechtigungsabfrage per Stimme
  src/conversation.js                Claude-Aufrufe mit Streaming, Werkzeug-Schleife, Zeitbudget
  src/prompt.js                      Systemprompt
  src/voice.js                       Zwischenansagen über die Progressive Response API
  src/state.js                       Gesprächsverlauf und Profil (DynamoDB oder Sitzung)
  src/briefing.js                    Morgen-Briefing mit parallelem Vorabruf
  src/tools/                         Werkzeuge: Kalender, Mail, Aufgaben, Kontakte, Erinnerungen, Timer, Wetter, Gedächtnis
  src/alexa-api.js, google-api.js, weather-api.js   REST-Zugriffe
  test/                              Tests (node:test), laufen auf Node.js 16 und 22
  scripts/chat.js                    Den Skill im Terminal ausprobieren
```

### Ablauf einer Anfrage

1. Alexa erkennt "Alexa, frag Claude, …" und schickt den Text über den Auffang-Intent `ChatIntent` an die Lambda-Funktion.
2. Der Skill lädt Verlauf und Profil, baut den Systemprompt (fester Teil im Prompt-Cache, dazu Name, Ort und gemerkte Fakten) und ruft Claude gestreamt auf.
3. Braucht Claude Daten, ruft es Werkzeuge auf; der Skill führt sie parallel aus und gibt die Ergebnisse zurück. Die Websuche läuft direkt bei Anthropic.
4. Dauert es, spricht Alexa Zwischenansagen. Ab etwa 3,5 Sekunden werden fertige Sätze schon gesprochen, während Claude weiterschreibt.
5. Rund sieben Sekunden nach der Anfrage ist Schluss: Was fertig ist, wird gesagt, der Rest kommt mit "weiter".

### Entscheidungen

- **Messages API statt Managed Agents:** Alexa gibt jedem Aufruf acht Sekunden und ein eigenes, kurzlebiges Zugriffstoken für ihre APIs. Ein selbst gesteuerter, gestreamter Aufruf pro Anfrage passt dazu besser als eine langlebige Agenten-Sitzung, und Zwischenansagen lassen sich so an den Textstrom koppeln.
- **Claude Opus 5.5 mit `effort: low`:** das klügste Modell, mit wenig Denkzeit, damit es in Alexas Zeitfenster passt. Denken ist bei Opus 5.5 immer an; `effort` steuert, wie viel.
- **Serverseitiger Fallback (`fallbacks: "default"`):** Lehnt ein Sicherheitsfilter eine harmlose Anfrage fälschlich ab, antwortet im selben Aufruf ein Ersatzmodell.
- **Prompt-Caching:** fester Systemprompt mit eigenem Cache-Punkt, dazu automatisches Caching für den wachsenden Verlauf. Die Uhrzeit steht in der Nutzernachricht statt im Systemprompt, damit der Cache hält.
- **Denkblöcke:** Innerhalb eines Zuges gehen sie unverändert an Claude zurück, auch über die Berechtigungsabfrage hinweg (Systemprompt und Werkzeuge werden dafür mitgespeichert). Im gespeicherten Verlauf früherer Züge fallen sie weg.
- **Werkzeugeingaben werden gestreamt** (`eager_input_streaming`) und deshalb im Skill selbst gegen das Schema geprüft.
- **Websuche in der Grundversion** (`web_search_20250305`), weil sie schneller antwortet als die Variante mit dynamischem Filtern.
- **Node.js 16 und neuer:** Alexa-hosted Skills nutzen eine ältere Node.js-Version ohne eingebautes `fetch`; `src/polyfills.js` rüstet es nach.

### Lokal testen

```bash
cd lambda
npm install
npm test          # alle Tests, ohne Netz und ohne API-Schlüssel
npm run chat      # Gespräch im Terminal, braucht ANTHROPIC_API_KEY
```

`npm run chat` schickt jede Eingabe wie eine gesprochene Anfrage an den Skill. Mit der Umgebungsvariable `GOOGLE_ACCESS_TOKEN` (ein OAuth-Zugriffstoken mit den Scopes aus Schritt 4) funktionieren auch Kalender und Mails. Erinnerungen und Timer gehen nur auf einem echten Echo.
