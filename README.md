# Claude für Alexa

Ein Alexa-Skill, der Alexas Gehirn so weit wie möglich durch Claude ersetzt. Du sprichst mit deinem Echo, und Claude antwortet: frei formuliert, mit Gedächtnis, mit Zugriff auf Google Kalender, Gmail, Google Aufgaben und Kontakte, mit Alexa-Erinnerungen, Timern, Wetter und Websuche. Auf Wunsch steuert Claude auch dein Smart Home über Tuya (Smart Life) oder Home Assistant, legt Zeitpläne auf den Geräten an und schickt dir Stromverbrauchsmessungen als Datei.

> Der Code ist fertig. Für den Betrieb fehlen noch ein paar Dinge, die nur du machen kannst: einen Anthropic-API-Schlüssel anlegen, in deinem AWS-Konto die Lambda-Funktion einrichten, den Skill in der Alexa-Konsole anlegen und (für Kalender und Mails) Google verbinden. Die Anleitung steht unten unter [Einrichtung](#einrichtung).

## Inhalt

- [Was Claude kann](#was-claude-kann)
- [So sprichst du mit Claude](#so-sprichst-du-mit-claude)
- [Morgens wecken lassen und Briefing hören](#morgens-wecken-lassen-und-briefing-hören)
- [Grenzen und wie man sie umgeht](#grenzen-und-wie-man-sie-umgeht)
- [Einrichtung](#einrichtung)
- [Smart Home](#smart-home)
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
| Smart Home (Tuya, Home Assistant) | "Mach das Licht im Wohnzimmer aus", "Dimm die Stehlampe auf 30 Prozent, warmweiß", "Starte die Szene Filmabend", "Ist die Kaffeemaschine noch an?", "Wie warm ist es im Bad?" |
| Zeitpläne | "Mach die Stehlampe werktags um 6:30 an und um 22 Uhr aus", "Schalt die Kaffeemaschine in einer halben Stunde aus", "Weck mich um halb sieben mit Licht", "Welche Zeitpläne gibt es?" |
| Strom | "Was zieht die Waschmaschine gerade?", "Wie viel Strom hat der Trockner heute gebraucht?", "Tracke den Stromverbrauch der Waschmaschine in den nächsten drei Stunden jede Minute und schick mir die Datei per Mail." |
| Alexa bedienen (mit Home Assistant) | "Stell einen Wecker für 6 Uhr", "Spiel WDR 2 in der Küche", "Setz Milch auf Alexas Einkaufsliste." Claude lässt Alexa den Befehl ausführen. |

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
3. **Mit Smart Home:** Mit Home Assistant und der Integration *Alexa Devices* stellt Claude auf "Weck mich um halb sieben" einen echten Alexa-Wecker. Mit einer Lampe in Tuya oder Home Assistant gibt es zusätzlich einen Lichtwecker, der vorher langsam heller wird (siehe [Smart Home](#smart-home)).

## Grenzen und wie man sie umgeht

- **"Claude" als Aktivierungswort geht nicht.** Echo-Geräte hören nur auf Alexa, Amazon, Echo, Computer oder Ziggy, und das kann kein Skill ändern. Am nächsten kommst du so: In der Alexa-App eine Routine mit dem Auslöser *Wenn du etwas sagst* → "Claude" und der Aktion *Benutzerdefiniert* → `öffne Claude` anlegen. Dann reicht "Alexa, Claude", und du bist im Gesprächsmodus. Wer mag, stellt das Aktivierungswort auf "Computer" um.
- **Was ein Skill nicht steuern kann:** Alexas eigene Smart-Home-Geräte, Musik und Radio, Anrufe, Drop In, Lautstärke, Alexas eigene Wecker und Alexas Einkaufsliste. Licht, Steckdosen und Co. steuert Claude stattdessen direkt über Tuya oder Home Assistant (siehe [Smart Home](#smart-home)). Mit Home Assistant und der Integration *Alexa Devices* lässt Claude außerdem Alexa selbst Befehle ausführen, vom Wecker bis zum Radio. Ohne das sagt Claude dir, welcher Satz an Alexa direkt funktioniert. Listen führt Claude in Google Tasks.
- **Acht Sekunden:** Alexa wartet auf jeden Skill höchstens etwa acht Sekunden. Dauert eine Antwort länger, sagt Claude, was fertig ist, und fragt "Soll ich weitermachen?". Ein "Ja" setzt die Antwort fort.
- **Nur auf Ansprache:** Ein Skill kann nicht von sich aus sprechen. Ausnahme sind Erinnerungen und Timer, die Claude für dich anlegt. Zeitpläne laufen auf den Smart-Home-Geräten selbst, und für Mails nach einer Strommessung weckt ein kleiner [Helfer](helper/README.md) den Skill.
- **Spracherkennung:** Was du sagst, erkennt zuerst Alexa. Verhört sie sich, deutet Claude das meist richtig, aber nicht immer.

## Einrichtung

Du brauchst ein Amazon-Entwicklerkonto (dasselbe Amazon-Konto wie auf deinem Echo), ein AWS-Konto, einen Anthropic-API-Schlüssel und für Kalender und Mails ein Google-Cloud-Projekt. Seit dem 8. Dezember 2026 lassen sich keine neuen Alexa-hosted Skills mehr anlegen ([Amazon](https://developer.amazon.com/de-DE/docs/alexa/hosted-skills/alexa-hosted-skills-create.html)). Der Skill läuft deshalb als Lambda-Funktion in deinem eigenen AWS-Konto; bei privater Nutzung kostet das praktisch nichts (siehe [Kosten](#kosten)). Der Skill bleibt im Entwicklungsmodus: Er funktioniert nur auf deinen eigenen Geräten, und du musst ihn nicht zur Zertifizierung einreichen.

### 1. API-Schlüssel für Claude

1. In der [Claude Console](https://platform.claude.com/) anmelden, unter *Billing* eine Zahlungsmethode hinterlegen und Guthaben kaufen. Unter *Spend limits* lässt sich ein Monatslimit setzen. Mit Claude Max, Ultra oder Team gibt es stattdessen monatliches API-Guthaben: auf [claude.ai](https://claude.ai) unter *Settings → Billing* im Abschnitt *API credits* die Console-Organisation verknüpfen ([Details](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)).
2. Auf der Seite [API keys](https://platform.claude.com/keys/api-keys) *Create key* klicken (bietet der Dialog zuerst andere Wege an: *Continue with an API key*). Als *Scope* einen Workspace wählen, zum Beispiel *Default*, nicht die ganze Organisation: Ein Schlüssel für die Organisation braucht bei jeder Anfrage eine Workspace-Angabe, die der Skill nicht mitschickt. Als Ablauf *Never*, sonst verstummt der Skill an dem Tag, an dem der Schlüssel abläuft.
3. Den Schlüssel sofort kopieren, die Console zeigt ihn nur einmal. Er beginnt mit `sk-ant-`.

### 2. AWS-Konto

Auf [aws.amazon.com](https://aws.amazon.com/) ein Konto anlegen. Seit September 2026 landen neue Kunden oft im vereinfachten **AWS (new)** ([AWS](https://aws.amazon.com/about-aws/whats-new/2026/09/New-AWS-Builder-Experience/)); du erkennst es daran, dass die Konsole oben rechts keine Regionsauswahl zeigt. Beide Arten von Konto funktionieren, nur die Schritte unterscheiden sich.

**Mit AWS (new):**

1. Region und *erweiterte Funktionen* nicht anfassen. AWS weist deinem Projekt anhand deiner Anschrift eine Region zu, in Europa **Europa (Stockholm) eu-north-1** ([AWS](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html)). Alexa kann Lambda-Funktionen dort aufrufen ([Amazon](https://developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-an-aws-lambda-function.html)), und Lambda, DynamoDB, IAM und CloudShell gibt es auch in diesem Konto ([AWS](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html)).
2. Das Konto startet im Free Tier mit 100 Dollar Guthaben und kostet nichts. Nach sechs Monaten, oder wenn das Guthaben aufgebraucht ist, verlangt AWS das Upgrade auf den Paid Plan: auf [settings.aws.com](https://settings.aws.com) unter *Billing → Upgrade* eine Zahlungsmethode hinterlegen und danach ein Ausgabenlimit (*Spend limit*) für das Projekt setzen ([AWS](https://docs.aws.amazon.com/accounts/latest/reference/upgrade-account.html)). Am Limit pausiert AWS das Projekt, und der Skill schweigt, bis du das Limit anhebst.

**Mit der klassischen Anmeldung** (Kreditkarte, Telefonnummer und Wahl des Plans):

1. Den **Paid plan** (kostenpflichtiger Plan) nehmen. Der *Free plan* schließt das Konto nach sechs Monaten automatisch, und mit ihm den Skill ([AWS](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html)). Auch im Paid plan bleibt Lambda bei privater Nutzung im dauerhaft kostenlosen Kontingent, DynamoDB kostet wenige Cent im Jahr, und neue Konten bekommen 100 Dollar Startguthaben.
2. Empfohlen: In der AWS-Konsole oben in der Suche *Budgets* eingeben, *Budget erstellen* und die Vorlage für ein Budget ohne Ausgaben (*Zero spend budget*) wählen. Dann schickt AWS eine Mail, sobald irgendetwas Geld kostet.
3. Oben rechts die Region **Europa (Irland) eu-west-1** wählen. Alle folgenden AWS-Schritte spielen in dieser Region.

### 3. Skill in der Alexa-Konsole anlegen

1. [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) öffnen → *Create Skill*.
2. Name `Claude`, Sprache *German (DE)*, Typ *Other* → *Custom*, Hosting **Provision your own**, Vorlage *Start from scratch* → *Create skill*.
3. *Build → Interaction Model → JSON Editor*: die Datei [`skill-package/interactionModels/custom/de-DE.json`](skill-package/interactionModels/custom/de-DE.json) in das Feld ziehen oder ihren Inhalt einfügen, *Save*, dann *Build skill*. Danach steht unter *Invocations* der Aufrufname "claude".
4. *Build → Tools → Permissions*: **Reminders**, **Timers**, **Customer Name** (Full Name und Given Name), **Customer Email Address**, **Device Address** (Full Address) und **Location Services** einschalten. Das sind die Berechtigungen aus [`skill-package/skill.json`](skill-package/skill.json).
5. *Build → Endpoint*: **AWS Lambda ARN** wählen und *Your Skill ID* kopieren (beginnt mit `amzn1.ask.skill.`). Die Seite offen lassen, die Adresse der Funktion kommt in Schritt 5.

### 4. Lambda-Funktion in AWS anlegen

**Schnellweg:** Statt der Schritte 4.1 bis 4.9 kannst du in der AWS-Konsole oben in der Leiste auf das Symbol *CloudShell* (`>_`) klicken oder *CloudShell* in die Suche eingeben, warten, bis die Eingabezeile erscheint, und diese Zeile einfügen:

```bash
curl -fsSLO https://raw.githubusercontent.com/SCPengineering/AlexaSkills/main/aws/einrichten.sh && bash einrichten.sh
```

Das [Skript](aws/einrichten.sh) fragt nach der Skill-ID aus Schritt 3.5, dem API-Schlüssel (die Eingabe bleibt unsichtbar), deinem Vornamen und deinem Ort. Dann legt es in der Region der CloudShell (bei AWS (new) der deines Projekts, sonst der oben rechts gewählten) Tabelle, Rolle, Funktion und Alexa-Auslöser an, begrenzt die Logs auf 30 Tage und stellt eine Testfrage (kostet etwa einen Cent). Am Ende zeigt es die Funktions-ARN für Schritt 5. Von Hand geht es so (die Links öffnen die Konsole in deiner Region):

1. Das fertige Paket herunterladen: [claude-alexa-skill.zip](https://github.com/SCPengineering/AlexaSkills/releases/latest/download/claude-alexa-skill.zip). GitHub baut es nach jeder Änderung neu ([Workflow](.github/workflows/lambda.yml)); selbst bauen geht mit `cd lambda && npm run package`.
2. [DynamoDB → Tabelle erstellen](https://console.aws.amazon.com/dynamodbv2/home#create-table): Tabellenname `claude-alexa`, Partitionsschlüssel `id` (Zeichenfolge), sonst die Standardeinstellungen → *Tabelle erstellen*.
3. [Lambda → Funktion erstellen](https://console.aws.amazon.com/lambda/home#/create/function): *Ohne Vorgabe erstellen*, Name `claude-alexa`, Laufzeit **Node.js 24.x** → *Funktion erstellen*.
4. Reiter *Code*: *Hochladen von → .zip-Datei*, das Paket wählen → *Speichern*. Dass die Konsole den Code danach nicht mehr im Editor zeigt, weil das Paket zu groß ist, ist normal.
5. Reiter *Konfiguration → Allgemeine Konfiguration → Bearbeiten*: Arbeitsspeicher **512 MB**, Zeitüberschreitung **30 Sekunden** → *Speichern*. Mehr Speicher macht den Start schneller. Die 30 Sekunden braucht nur der Versand nach einer Strommessung; Alexa selbst wartet weiterhin höchstens acht Sekunden.
6. *Konfiguration → Umgebungsvariablen → Bearbeiten*: `ANTHROPIC_API_KEY` mit dem Schlüssel aus Schritt 1 und `ALEXA_SKILL_ID` mit der Skill-ID aus Schritt 3.5 hinzufügen, nach Wunsch auch `USER_NAME` und `HOME_CITY` (zum Beispiel `Max` und `Köln`) → *Speichern*. Alle weiteren Einstellungen erklärt [`lambda/.env.example`](lambda/.env.example).
7. *Konfiguration → Berechtigungen*: auf den Rollennamen klicken. In IAM *Berechtigungen hinzufügen → Inline-Richtlinie erstellen*, auf *JSON* umschalten, den Inhalt durch Folgendes ersetzen, *Weiter*, Name `claude-alexa-dynamodb` → *Richtlinie erstellen*:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["dynamodb:GetItem", "dynamodb:PutItem"],
         "Resource": "arn:aws:dynamodb:*:*:table/claude-alexa"
       }
     ]
   }
   ```

8. Zurück in der Funktion: *Auslöser hinzufügen* → Quelle **Alexa** → *Alexa Skills Kit*, die Überprüfung der Skill-ID aktiviert lassen, die Skill-ID einfügen → *Hinzufügen*.
9. Oben in der Funktionsübersicht die **Funktions-ARN** kopieren. Sie beginnt mit `arn:aws:lambda:` und deiner Region, also `arn:aws:lambda:eu-north-1:` bei AWS (new) in Europa oder `arn:aws:lambda:eu-west-1:` in Irland.

### 5. Endpoint eintragen und testen

1. In der Alexa-Konsole unter *Build → Endpoint* die ARN bei *Default Region* einfügen → *Save*.
2. Reiter *Test*: oben *Development* einstellen, `öffne claude` tippen, dann `wie spät ist es`. Antwortet Claude, läuft der Skill.

### 6. Google verbinden (Kalender, Gmail, Aufgaben, Kontakte)

**In der [Google Cloud Console](https://console.cloud.google.com/):**

1. Ein neues Projekt anlegen, zum Beispiel "Claude Alexa".
2. Unter *APIs & Services → Library* diese vier APIs aktivieren: **Gmail API**, **Google Calendar API**, **Google Tasks API**, **People API**.
3. *Google Auth Platform* (früher *OAuth consent screen*) einrichten: App-Name "Claude Alexa", deine Mail als Support-Adresse. Als Zielgruppe (*Audience*) **Personal** wählen, wenn Google das anbietet, sonst *External*. *Personal* ist für Apps nur für dich gedacht: keine Prüfung, kein Warnhinweis, und die Anmeldung läuft nicht nach sieben Tagen ab. Verknüpfen kann sich dann aber nur das Google-Konto, mit dem du das Projekt anlegst, und die Wahl lässt sich nicht mehr ändern. Unter *Data Access* diese Scopes hinzufügen:
   - `https://www.googleapis.com/auth/gmail.modify`
   - `https://www.googleapis.com/auth/calendar`
   - `https://www.googleapis.com/auth/tasks`
   - `https://www.googleapis.com/auth/contacts.readonly`
   - `https://www.googleapis.com/auth/contacts.other.readonly`
4. Nur bei *External*: Unter *Audience* die App **veröffentlichen** (*Publish app*, Status "In production"). Im Status "Testing" laufen Googles Anmeldungen nach sieben Tagen ab, und Claude käme dann nicht mehr an Kalender und Mails. Eine Prüfung durch Google brauchst du für den Eigengebrauch nicht; beim Verknüpfen zeigt Google dann einen Warnhinweis, den du über *Erweitert → Weiter zu Claude Alexa* bestätigst.
5. Unter *Clients* (früher *Credentials*) einen **OAuth-Client** vom Typ *Web application* anlegen. Bei *Authorized redirect URIs* die drei *Alexa Redirect URLs* aus Schritt 6 eintragen. Client-ID und Client-Secret sofort notieren: Das Secret zeigt Google nur direkt nach dem Anlegen vollständig an.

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

### 7. Berechtigungen freigeben

Ebenfalls in der Alexa-App beim Skill unter *Einstellungen → Berechtigungen verwalten*: Erinnerungen, Timer, Vorname und Geräteadresse erlauben. Erinnerungen und Timer fragt Alexa sonst beim ersten Mal per Stimme ab. Die Adresse braucht Claude nur fürs Wetter, wenn `HOME_CITY` nicht gesetzt ist; genutzt wird nur Ort und Postleitzahl. Das Manifest fragt außerdem vollen Namen, E-Mail-Adresse und Standort an, damit spätere Funktionen ohne neue Freigabe auskommen; der Code liest diese drei derzeit nicht.

### 8. Ausprobieren

- Auf dem Echo: "Alexa, öffne Claude." Skills im Entwicklungsmodus laufen automatisch auf allen Geräten deines Amazon-Kontos.
- Ohne Echo im Terminal: siehe [Technik → Lokal testen](#lokal-testen).

### Neue Version einspielen

Nach einer Änderung am Code in der CloudShell die Zeile aus Schritt 4 noch einmal einfügen (bei der klassischen Anmeldung in derselben Region wie beim ersten Mal) und bei allen Fragen Enter drücken; deine übrigen Umgebungsvariablen bleiben stehen. Von Hand: das Paket neu herunterladen und in der Lambda-Funktion unter *Code → Hochladen von → .zip-Datei* hochladen. Hat sich etwas in `skill-package/` geändert, also Sprachmodell oder Berechtigungen, zusätzlich Schritt 3.3 bzw. 3.4 wiederholen.

## Smart Home

Claude schaltet Licht, Steckdosen, Schalter, Rollläden, Heizkörperthermostate und Szenen, legt Zeitpläne direkt auf den Geräten an und wertet den Stromverbrauch von Steckdosen mit Messfunktion aus. Dafür spricht der Skill selbst mit der **Tuya Cloud** (Smart Life, Tuya Smart und die vielen Marken, die darauf aufbauen) und auf Wunsch zusätzlich mit **Home Assistant**. Ohne diese Einstellungen bleibt alles wie vorher; die Smart-Home-Werkzeuge erscheinen dann gar nicht.

> **Warum nicht über Alexa?** Amazon lässt Skills weder Alexas Smart-Home-Geräte schalten noch Routinen anlegen. Deshalb geht der Skill direkt zur Cloud des Herstellers. Die Geräte bleiben trotzdem in Alexa eingebunden, "Alexa, Licht aus" funktioniert weiter wie bisher.

### Tuya einrichten (einmalig, etwa 15 Minuten)

1. Auf [platform.tuya.com](https://platform.tuya.com) ein Entwicklerkonto anlegen. Das ist ein eigenes Konto, nicht das der Smart-Life-App.
2. *Cloud → Development → Create Cloud Project*: Name zum Beispiel "Claude", *Industry* Smart Home, *Development Method* **Smart Home**, *Data Center* **Central Europe Data Center**. Das Rechenzentrum muss zu dem Land passen, mit dem du in der Smart-Life-App angemeldet bist; für Deutschland ist das Mitteleuropa.
3. Im folgenden Assistenten die vorgeschlagenen API-Dienste übernehmen (*Authorize*). Gebraucht werden **IoT Core**, **Authorization Token Management** und **Smart Home Basic Service**, für Szenen außerdem **Smart Home Scene Linkage**. Fehlt später einer, lässt er sich im Projekt unter *Service API* nachtragen.
4. Im Projekt *Devices → Link App Account → Add App Account*. In der Smart-Life-App unter *Ich* oben rechts das Scan-Symbol antippen, den QR-Code scannen und bestätigen. Danach stehen deine Geräte unter *All Devices*.
5. Auf der Übersichtsseite des Projekts (*Overview*) stehen **Access ID** und **Access Secret** (manchmal *Client ID* und *Client Secret* genannt). Beides in der Lambda-Funktion unter *Konfiguration → Umgebungsvariablen → Bearbeiten* als neue Variablen eintragen (Schlüssel links, Wert rechts) und *Speichern*:
   ```
   TUYA_ACCESS_ID=…
   TUYA_ACCESS_SECRET=…
   TUYA_REGION=eu
   ```
6. Ausprobieren: "Alexa, frag Claude, welche Geräte ich habe."

Gerätenamen und Räume kommen aus der Smart-Life-App; eindeutige Namen helfen. Claude versteht "Licht im Wohnzimmer", "alle Lichter" oder "Steckdose Kaffeemaschine" und fragt nach, wenn mehrere Geräte passen. Mit `ECHO_RAUM=Schlafzimmer` meint "Mach das Licht an" ohne Raumangabe die Lampen im Schlafzimmer.

**Testphase verlängern:** Tuya stellt IoT Core für private Projekte kostenlos als Testphase bereit, die nach einiger Zeit abläuft und sich kostenlos verlängern lässt. Sagt Claude, die Testphase sei abgelaufen, unter *Cloud → Cloud Services → IoT Core → My Subscriptions* auf *Extend Trial Period* klicken und kurz begründen, etwa "private smart home control".

### LEDVANCE SMART+

LEDVANCE verkauft unter SMART+ mehrere Gerätefamilien, und nur eine davon läuft über Tuya:

| Geräte | Technik | So erreicht Claude sie |
| --- | --- | --- |
| **SMART+ WiFi** (App "LEDVANCE SMART+") | Tuya unter LEDVANCE-Namen | Ein Konto der LEDVANCE-App lässt sich nicht mit dem Tuya-Projekt verknüpfen, nur Smart Life oder Tuya Smart. Deshalb die Geräte in die Smart-Life-App umziehen: in der LEDVANCE-App entfernen, das Gerät zurücksetzen (siehe Anleitung, bei Lampen meist mehrmals hintereinander aus- und einschalten) und in Smart Life neu hinzufügen. Danach funktionieren sie wie alle Tuya-Geräte, mit Zeitplänen und, bei Steckdosen, mit Strommessung. |
| **SMART+ mit Matter** (Matter-Logo, oft auch Thread) | Matter, kein Tuya | Über Home Assistant mit der Matter-Integration. Ohne Home Assistant bleiben sie nur in Alexa schaltbar. |
| **SMART+ Zigbee** und **Bluetooth** | Zigbee bzw. Bluetooth | Über Home Assistant mit Zigbee-Stick, sonst nur in Alexa. |

Vor dem Umzug von WiFi-Geräten: Zeitpläne aus der LEDVANCE-App notieren, sie gehen dabei verloren. In der Alexa-App danach den Skill "Smart Life" verknüpfen, damit Alexa die Geräte weiter direkt schalten kann, und Alexa-Routinen mit diesen Geräten neu zuordnen. Lässt sich ein Gerät nicht in Smart Life einbinden, bleibt es in der LEDVANCE-App und ist für Claude nur über Home Assistant mit *Alexa Devices* erreichbar (siehe unten).

### Home Assistant (optional)

Wer Home Assistant nutzt, kann es zusätzlich zu Tuya oder stattdessen anbinden. Claude sieht dann alle Geräte dort, egal von welchem Hersteller, legt Zeitpläne als Automationen an (Name beginnt mit "Claude:") und nutzt Leistungssensoren für die Strommessung.

1. Home Assistant muss aus dem Internet per HTTPS erreichbar sein, weil der Skill in der AWS-Cloud läuft, zum Beispiel über Home Assistant Cloud (Nabu Casa) oder eine eigene Domain.
2. Im Profil (unten links) unter *Sicherheit* ein **langlebiges Zugangstoken** erstellen. Der Benutzer braucht Administratorrechte, weil Claude Automationen anlegt.
3. In der Lambda-Funktion unter *Konfiguration → Umgebungsvariablen* `HOME_ASSISTANT_URL` (`https://…`) und `HOME_ASSISTANT_TOKEN` eintragen. Mit `HOME_ASSISTANT_EXCLUDE` blendest du Entitäten aus.

**Alexa selbst bedienen:** Mit der Home-Assistant-Integration **Alexa Devices** (*Einstellungen → Geräte & Dienste → Integration hinzufügen*, mit dem Amazon-Konto anmelden) lässt Claude einen Echo Sprachbefehle ausführen, als hättest du sie gesagt. Damit gehen auch Dinge, die ein Skill sonst nicht darf: echte Wecker, Musik und Radio, Lautstärke, Ankündigungen, Alexas Einkaufsliste sowie Geräte und Routinen, die nur in Alexa stecken. `ALEXA_GERAET` legt fest, welcher Echo das ausführt. Einkäufe, Anrufe und Drop In löst Claude nur aus, wenn du es ausdrücklich sagst.

Türschlösser und Garagentore öffnet Claude per Sprache nicht, außer du setzt `SMART_HOME_ALLOW_SENSITIVE=true`.

### Zeitpläne

- "Mach die Stehlampe werktags um 6:30 an und um 22 Uhr aus": Claude legt zwei Timer direkt beim Gerät in der Tuya Cloud an (bei Home Assistant zwei Automationen). Sie laufen ohne Alexa und ohne den Skill.
- "Schalt die Kaffeemaschine in einer halben Stunde aus": Hat das Gerät einen eingebauten Countdown, nutzt Claude ihn; er erscheint auch in der Smart-Life-App.
- "Weck mich um halb sieben mit Licht": Lichtwecker. Bei Tuya wird die Lampe ab 6:10 Uhr in fünf Stufen warmweiß heller und ist um 6:30 Uhr ganz hell, bei Home Assistant mit stufenlosem Übergang. Dazu bietet Claude einen Weckton an.
- "Welche Zeitpläne hat die Stehlampe?", "Pausier den Zeitplan", "Lösch ihn": Claude zeigt auch Zeitpläne aus der App, löscht aber nur auf deinen ausdrücklichen Wunsch.

Die Smart-Life-App zeigt Claudes Tuya-Zeitpläne je nach Gerät nicht in ihrer eigenen Zeitplan-Liste, weil sie in einer eigenen Kategorie liegen. Sie laufen trotzdem, und Claude kann sie auflisten, pausieren und löschen.

### Strom messen und als Datei schicken

Mit Steckdosen, die den Verbrauch messen (in Smart Life zeigen sie Watt und kWh):

- "Was zieht die Waschmaschine gerade?": aktuelle Leistung.
- "Wie viel Strom hat der Trockner heute gebraucht?": Verbrauch, Durchschnitt, Spitze und mit `STROMPREIS` die Kosten.
- "Schick mir den Verlauf der Waschmaschine von heute Vormittag als Datei": CSV-Datei per Gmail.
- "Tracke den Stromverbrauch der Waschmaschine in den nächsten drei Stunden mit Datenpunkten jeder Minute und schick mir die Datei danach als E-Mail": genau so.

**So funktioniert es:** Die Steckdose meldet ihre Leistung bei jeder Änderung an die Tuya Cloud, und Tuya hebt diese Meldungen etwa eine Woche auf. Niemand muss also minütlich nachfragen. Nach dem Ende holt der Skill die Meldungen, rechnet daraus einen Wert pro Minute (zeitgewichteter Mittelwert; zwischen zwei Meldungen gilt der letzte Wert) und schickt eine CSV-Datei, die Excel direkt öffnet: Zeit, Leistung in Watt und Energie seit Beginn in Wattstunden. In der Mail stehen außerdem Durchschnitt, Spitze, Verbrauch und Kosten.

**Versand nach dem Ende:** Ein Alexa-Skill läuft nur, solange jemand mit ihm spricht. Damit die Mail trotzdem von selbst kommt, gibt es zwei Wege:

- **Mit Helfer (empfohlen):** ein kostenloses Google Apps Script, das den Skill zum Ende über Alexas Skill Messaging weckt. Die Mail kommt dann ein paar Minuten nach dem Ende von selbst. Einrichtung in etwa zehn Minuten: [helper/README.md](helper/README.md).
- **Ohne Helfer:** Alexa erinnert dich zum Ende, und du sagst "Alexa, frag Claude nach der Messung". Claude schickt die Datei dann sofort.

Messungen reichen bis zu sieben Tage zurück oder voraus. Im Gespräch bleiben dem Skill nur wenige Sekunden zum Laden der Messwerte; ist ein langer Zeitraum mit sehr vielen Meldungen dafür zu viel, sagt Claude das, und du nimmst einen kürzeren. Beim Versand über den Helfer hat er bis zum Zeitlimit der Lambda-Funktion Zeit (30 Sekunden, Schritt 4.5), das reicht meist auch für mehrere Tage. Drei Stunden minütlich sind in beiden Fällen kein Problem. Mit Home Assistant geht dasselbe mit jedem Leistungssensor; die Werte kommen dann aus dem Verlauf von Home Assistant.

## Einstellungen

Einstellungen sind Umgebungsvariablen der Lambda-Funktion (*Konfiguration → Umgebungsvariablen*); nach dem Speichern gelten sie ab der nächsten Anfrage. Alle stehen mit Erklärung in [`lambda/.env.example`](lambda/.env.example). Die Datei selbst brauchst du nur zum lokalen Testen. Die wichtigsten:

| Variable | Standard | Wofür |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | – | Pflicht |
| `ALEXA_SKILL_ID` | – | Empfohlen: Die Funktion beantwortet dann nur Anfragen deines Skills |
| `CLAUDE_MODEL` | `claude-opus-5-5` | `claude-sonnet-5-5` ist halb so teuer und etwas schneller |
| `CLAUDE_EFFORT` | `low` | `medium` denkt gründlicher, braucht aber länger; bei Alexas 8 Sekunden ist `low` meist besser |
| `CLAUDE_SPEED` | `standard` | `fast` antwortet schneller und kostet das Doppelte |
| `USER_NAME` | Vorname aus dem Amazon-Konto | wie Claude dich anspricht |
| `HOME_CITY` | Ort aus der Geräteadresse | Wohnort fürs Wetter |
| `KEEP_SESSION_OPEN` | `auto` | `always`: Alexa hört nach jeder Antwort weiter zu |
| `HISTORY_MAX_TURNS`, `CONTEXT_TTL_MINUTES` | `8`, `30` | wie viel und wie lange Claude den Gesprächsverlauf behält |
| `WEB_SEARCH` | `true` | Websuche ein oder aus |
| `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, `TUYA_REGION` | –, –, `eu` | Smart Home über das eigene Tuya-Cloud-Projekt |
| `HOME_ASSISTANT_URL`, `HOME_ASSISTANT_TOKEN` | – | Smart Home über Home Assistant, dazu Alexa-Befehle mit *Alexa Devices* |
| `ECHO_RAUM` | – | Raum des Echos: "Licht an" meint dann die Lampen dort |
| `STROMPREIS` | – | Euro je kWh für die Kostenangabe, zum Beispiel `0,32` |
| `REPORT_EMAIL` | Adresse des Google-Kontos | Empfänger der Strom-Dateien |
| `HELPER_URL`, `HELPER_SECRET` | – | Helfer für den automatischen Versand nach einer Messung |
| `DYNAMODB_TABLE` | `claude-alexa` | DynamoDB-Tabelle für Verlauf und Gemerktes |

## Kosten

- **Claude:** Opus 5.5 kostet 4 Dollar pro Million Eingabe-Token und 20 Dollar pro Million Ausgabe-Token. Systemprompt und Werkzeugbeschreibungen (rund 6.000 Token) werden zwischengespeichert und kosten bei der nächsten Frage nur ein Zwanzigstel; nach fünf Minuten Pause verfällt der Zwischenspeicher. Eine Frage kostet damit etwa ein bis vier Cent, mit Websuche etwa einen Cent mehr. Bei 20 Fragen am Tag sind das grob 10 bis 25 Euro im Monat, mit `claude-sonnet-5-5` etwa die Hälfte. In der Claude Console kannst du ein Ausgabenlimit setzen.
- **AWS:** Lambda bleibt bei privater Nutzung im dauerhaft kostenlosen Kontingent (eine Million Aufrufe und 400.000 GB-Sekunden im Monat), ebenso die Logs in CloudWatch. DynamoDB berechnet im Standardmodus (On-Demand) jeden Zugriff mit Bruchteilen eines Cents, bei privater Nutzung sind das wenige Cent im Jahr; 25 GB Speicher sind frei. Das Startguthaben eines neuen AWS-Kontos deckt das ohnehin. Bei AWS (new) begrenzt nach dem Upgrade das Ausgabenlimit die Kosten, bei der klassischen Anmeldung meldet das Budget aus Schritt 2 jede Ausgabe.
- **Google-APIs und Wetter (Open-Meteo):** für den Eigengebrauch kostenlos.
- **Smart Home:** Tuya Cloud (IoT Core als verlängerbare Testphase), Home Assistant und der Apps-Script-Helfer kosten nichts. Mit Smart Home wachsen Systemprompt und Werkzeugliste auf rund 9.000 Token; zwischengespeichert macht das pro Frage weniger als einen Cent aus.

## Datenschutz und Sicherheit

- **Wohin was geht:** Deine Sprache erkennt Amazon. Der erkannte Text geht an die Anthropic-API. Kalender, Mails, Aufgaben und Kontakte holt der Skill direkt bei Google und gibt Claude nur, was für die Antwort nötig ist. Fürs Wetter geht nur der Ort an Open-Meteo.
- **Was gespeichert wird:** Der Gesprächsverlauf liegt 30 Minuten in der DynamoDB-Tabelle `claude-alexa` in deinem AWS-Konto, gemerkte Fakten bleiben, bis du sie löschen lässt ("Vergiss alles, was du dir gemerkt hast"). "Neues Gespräch" löscht den Verlauf sofort.
- **Schlüssel:** API-Schlüssel und Zugangsdaten stehen nur in den Umgebungsvariablen deiner Lambda-Funktion (beim lokalen Testen in `lambda/.env`), nie im Repo. Das Repo ist öffentlich. Mit `ALEXA_SKILL_ID` nimmt die Funktion nur Anfragen deines eigenen Skills an.
- **Schutz vor untergeschobenen Anweisungen:** Inhalte aus Mails, Terminen und Webseiten behandelt Claude als Daten, nicht als Befehle. Zusätzlich verhindert der Code, dass eine Mail im selben Zug entworfen und gesendet wird: Senden geht erst, nachdem du den Entwurf gehört und in einer neuen Äußerung zugestimmt hast.
- **Smart Home:** Gerätenamen, Räume und Zustände gehen an Claude, wenn du danach fragst oder etwas schaltest. Schalten, Zeitpläne und Alexa-Befehle löst Claude nur auf deinen Wunsch aus, nie wegen eines Inhalts aus Mails oder Webseiten. Die Zugangsdaten für Tuya und Home Assistant stehen nur in den Umgebungsvariablen der Lambda-Funktion.
- **Strommessung:** Die CSV-Datei geht über dein Gmail an dich selbst (oder an `REPORT_EMAIL`). Der Helfer bei Google speichert nur Auftragsnummer, Zeitpunkt und deine anonyme Alexa-Nutzerkennung.
- **Logs:** Die Logs liegen in CloudWatch in deinem AWS-Konto. Standardmäßig landen keine Gesprächsinhalte darin, mit `DEBUG_LOG=true` schon, also nur zur Fehlersuche einschalten. AWS hebt Logs ohne Ablaufdatum auf; in CloudWatch unter *Protokollgruppen → /aws/lambda/claude-alexa → Aktionen → Aufbewahrungseinstellung bearbeiten* lässt sich das zum Beispiel auf einen Monat begrenzen.

## Fehlersuche

| Problem | Lösung |
| --- | --- |
| "Mir fehlt noch der API-Schlüssel für Claude" | In der Lambda-Funktion unter *Konfiguration → Umgebungsvariablen* `ANTHROPIC_API_KEY` eintragen und speichern (Schritt 4.6). |
| "Das Guthaben in der Claude Console ist aufgebraucht" | In der Claude Console unter *Billing* Guthaben kaufen oder *Auto-reload* einschalten. |
| "Der API-Schlüssel gilt für die ganze Organisation" | Einen neuen Schlüssel mit einem Workspace als *Scope* erstellen (Schritt 1) und in der Umgebungsvariable `ANTHROPIC_API_KEY` ersetzen. |
| Alexa sagt "Bei der Antwort des Skills ist ein Problem aufgetreten" | Logs ansehen: in der Lambda-Funktion *Überwachen → CloudWatch-Logs anzeigen*, dann den neuesten Log-Stream. Steht dort `Task timed out after 3.00 seconds`, ist das Zeitlimit noch auf 3 Sekunden (Schritt 4.5). `ID verification failed` heißt, `ALEXA_SKILL_ID` passt nicht zur Skill-ID. Sonst meist eine Zeitüberschreitung bei Claude: `CLAUDE_SPEED=fast` oder `CLAUDE_MODEL=claude-sonnet-5-5` probieren. |
| Der Skill ist nicht erreichbar, im Log steht gar nichts | Die Anfrage kommt nicht bei der Funktion an. Prüfen, ob die Funktions-ARN unter *Build → Endpoint* bei *Default Region* gespeichert ist (Schritt 5.1) und ob die Funktion den Auslöser *Alexa Skills Kit* mit genau dieser Skill-ID hat (Schritt 4.8). |
| Claude vergisst Gemerktes oder den Gesprächsverlauf | Im Log steht dann "Zustand konnte nicht geladen werden" oder "… gespeichert werden". Prüfen, ob es die Tabelle `claude-alexa` in derselben Region wie die Funktion mit dem Schlüssel `id` gibt (Schritt 4.2) und ob die Inline-Richtlinie an der Rolle der Funktion hängt (Schritt 4.7). Heißt die Tabelle anders, `DYNAMODB_TABLE` setzen. |
| Claude sagt, das Google-Konto sei nicht verknüpft | Schritt 6 prüfen und in der Alexa-App *Konto verknüpfen*. Klappt es nur sieben Tage lang, ist die Google-App noch im Status "Testing". |
| "API nicht aktiviert" | Die genannte Google-API in der Cloud Console aktivieren (Schritt 6.2). |
| Erinnerungen gehen nicht | In der Alexa-App beim Skill die Berechtigung für Erinnerungen erteilen. |
| Alexa versteht nur Teile der Frage | Etwas langsamer sprechen. Der Skill bekommt den Text über einen Auffang-Slot (`AMAZON.Person`); lässt der sich in deinem Sprachmodell nicht bauen, im Reiter *Build* einen eigenen Slot-Typ mit ein paar Beispielsätzen als Werten anlegen und dem Slot `anfrage` zuweisen. |
| Claude findet keine Smart-Home-Geräte | Im Tuya-Projekt unter *Devices* prüfen, ob das App-Konto verknüpft ist und die Geräte dort erscheinen. Wenn nicht: Das Rechenzentrum passt nicht zum Land der App, oder das verknüpfte Konto ist nicht Eigentümer des Haushalts. `TUYA_REGION` muss zum Rechenzentrum passen. |
| "Die kostenlose Testphase von IoT Core ist abgelaufen" | Im Tuya-Projekt *Cloud → Cloud Services → IoT Core → My Subscriptions → Extend Trial Period*. |
| "Dem Tuya-Cloud-Projekt fehlt ein API-Dienst" | Im Projekt unter *Service API* die genannten Dienste hinzufügen. |
| Ein Gerät reagiert nicht oder "unterstützt diesen Befehl nicht" | Manche Geräte kennen nur einen Teil der Befehle. Hilft das nicht, im Tuya-Projekt unter *Devices* den Befehlsmodus des Geräts (*Instruction Mode*) prüfen. |
| Die Mail nach einer Strommessung kommt nicht | Ohne Helfer kommt sie erst, wenn du nach der Erinnerung "Alexa, frag Claude nach der Messung" sagst. Mit Helfer: im Apps-Script-Projekt unter *Ausführungen* nachsehen und `einrichtungTesten` laufen lassen ([helper/README.md](helper/README.md)). |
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
  src/tools/                         Werkzeuge: Kalender, Mail, Aufgaben, Kontakte, Erinnerungen, Timer, Wetter, Gedächtnis, Smart Home
  src/smarthome/                     Tuya Cloud (signierte OpenAPI), Home Assistant, Gerätenamen, Befehle, Strom-Auswertung
  src/jobs.js                        Aufträge mit Wartezeit (Strommessung) und Versand per Skill Messaging
  src/alexa-api.js, google-api.js, weather-api.js   REST-Zugriffe
  test/                              Tests (node:test), laufen auf Node.js 22 und 24
  scripts/chat.js                    Den Skill im Terminal ausprobieren
  scripts/package.js                 Baut das Lambda-Paket dist/claude-alexa-skill.zip
helper/
  apps-script/Code.gs                Google-Apps-Script-Helfer, weckt den Skill über Skill Messaging
aws/einrichten.sh                    Richtet Tabelle, Rolle, Funktion und Alexa-Auslöser in der AWS CloudShell ein
.github/workflows/lambda.yml         Tests bei jeder Änderung, baut das Paket und legt es im Release "lambda" ab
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
- **Smart Home direkt beim Hersteller:** Skills dürfen Alexas Smart Home weder schalten noch Routinen anlegen. Der Skill signiert deshalb selbst Anfragen an die Tuya OpenAPI (HMAC-SHA256) und nutzt die REST-API von Home Assistant. Zeitpläne liegen als Timer bzw. Automationen im Smart Home und hängen nicht am Skill.
- **Strom aus den Geräteprotokollen statt Abfragen im Minutentakt:** Ein Skill kann nicht im Hintergrund laufen. Die Leistungsmeldungen speichert Tuya ohnehin; der Skill liest sie nach dem Ende und rechnet sie auf Minutenwerte um. Für den pünktlichen Versand weckt der Apps-Script-Helfer den Skill über die Skill Messaging API.
- **Eigene Lambda-Funktion statt Alexa-hosted:** Amazon nimmt seit dem 8. Dezember 2026 keine neuen Alexa-hosted Skills mehr an. Die Funktion läuft im eigenen AWS-Konto auf Node.js 24, Verlauf und Gemerktes liegen in einer eigenen DynamoDB-Tabelle. Das AWS SDK v3 liegt im Paket, weil AWS empfiehlt, sich nicht auf die Version in der Laufzeit zu verlassen. Das Zeitbudget für Aufträge des Helfers richtet sich nach der verbleibenden Laufzeit der Funktion.

### Lokal testen

```bash
cd lambda
npm install
npm test          # alle Tests, ohne Netz und ohne API-Schlüssel
npm run chat      # Gespräch im Terminal, braucht ANTHROPIC_API_KEY
npm run package   # Lambda-Paket bauen: dist/claude-alexa-skill.zip
```

`npm run chat` schickt jede Eingabe wie eine gesprochene Anfrage an den Skill. Mit der Umgebungsvariable `GOOGLE_ACCESS_TOKEN` (ein OAuth-Zugriffstoken mit den Scopes aus Schritt 6) funktionieren auch Kalender und Mails. Erinnerungen und Timer gehen nur auf einem echten Echo.
