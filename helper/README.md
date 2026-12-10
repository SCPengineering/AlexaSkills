# Helfer für Aufträge mit Wartezeit

Ein Alexa-Skill läuft nur, solange jemand mit Alexa spricht. Für Aufträge wie "Tracke den Stromverbrauch der Waschmaschine die nächsten drei Stunden und schick mir die Datei danach" muss aber jemand warten und den Skill zur richtigen Zeit wecken. Das übernimmt dieser kleine Helfer. Er läuft kostenlos als Google Apps Script unter deinem Google-Konto und weckt den Skill über Alexas **Skill Messaging API**. Der Skill holt dann die Messwerte und schickt die CSV-Datei per Gmail.

Ohne Helfer funktioniert die Strommessung auch: Dann stellt Claude zum Ende der Messung eine Alexa-Erinnerung, und du sagst "Alexa, frag Claude nach der Messung". Claude schickt die Datei dann im Gespräch.

Der Helfer läuft bei Google, nicht in deinem AWS-Konto, und kostet nichts. Er speichert nur die Auftragsnummer, den Zeitpunkt und deine anonyme Alexa-Nutzerkennung, keine Messwerte und keine Mailadressen.

## Einrichtung (etwa zehn Minuten)

### 1. Zugangsdaten für Skill Messaging holen

In der [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) deinen Skill öffnen, dann *Build → Tools → Permissions*. Ganz unten unter **Alexa Skill Messaging** stehen *Alexa Client Id* und *Alexa Client Secret*. Beide kopieren.

### 2. Ein Geheimnis ausdenken

Eine lange, zufällige Zeichenfolge, zum Beispiel aus einem Passwortgenerator (mindestens 16 Zeichen, besser 32). Sie schützt den Helfer: Nur wer sie kennt, kann Aufträge anlegen. Sie kommt gleich an zwei Stellen hinein.

### 3. Apps-Script-Projekt anlegen

1. [script.google.com](https://script.google.com) öffnen, *Neues Projekt*, oben den Namen "Claude-Helfer" vergeben.
2. Den Inhalt von `Code.gs` im Editor komplett durch [`apps-script/Code.gs`](apps-script/Code.gs) ersetzen und speichern.
3. Links auf das Zahnrad (*Projekteinstellungen*), ganz unten *Skripteigenschaften* → *Skripteigenschaft hinzufügen*:

   | Eigenschaft | Wert |
   | --- | --- |
   | `HELPER_SECRET` | das Geheimnis aus Schritt 2 |
   | `ALEXA_CLIENT_ID` | *Alexa Client Id* aus Schritt 1 |
   | `ALEXA_CLIENT_SECRET` | *Alexa Client Secret* aus Schritt 1 |

4. Zurück im Editor oben die Funktion `einrichtungTesten` auswählen und *Ausführen*. Google fragt nach Berechtigungen ("Mit externen Diensten verbinden", "Ausführen, wenn Sie nicht anwesend sind"). Weil das Skript dein eigenes ist, kommt ein Warnhinweis: *Erweitert → Zu Claude-Helfer wechseln → Zulassen*. Im Protokoll muss stehen: "Alles bereit: Amazon-Anmeldung klappt".

### 4. Als Web-App bereitstellen

1. Oben rechts *Bereitstellen → Neue Bereitstellung*, beim Zahnrad *Web-App* wählen.
2. *Ausführen als:* **Ich**. *Zugriff:* **Jeder** (der Helfer prüft das Geheimnis selbst).
3. *Bereitstellen* und die **Web-App-URL** kopieren. Sie endet auf `/exec`. Öffnest du sie im Browser, steht dort "Der Claude-Helfer läuft."

### 5. Skill verbinden

In der Lambda-Funktion in AWS unter *Konfiguration → Umgebungsvariablen → Bearbeiten* zwei Variablen hinzufügen (Schlüssel links, Wert rechts) und *Speichern*:

```
HELPER_URL=https://script.google.com/macros/s/…/exec
HELPER_SECRET=das Geheimnis aus Schritt 2
```

### 6. Ausprobieren

"Alexa, frag Claude: Tracke den Stromverbrauch der Waschmaschine zwei Minuten lang und schick mir die Datei." Etwa vier bis fünf Minuten später liegt die Mail im Postfach (zwei Minuten Messung, zwei Minuten Puffer, weil Tuya Messwerte mit kurzer Verzögerung speichert, dazu die Startzeit des Helfers).

## Wie es funktioniert

1. Claude legt den Auftrag im Gedächtnis des Skills an und schickt dem Helfer Auftragsnummer und Zeitpunkt.
2. Der Helfer legt dafür einen zeitgesteuerten Trigger an.
3. Zur Zeit holt er bei Amazon ein Token (Login with Amazon, Scope `alexa:skill_messaging`) und schickt eine Skill-Nachricht an `https://api.eu.amazonalexa.com/v1/skillmessages/users/<Nutzerkennung>`.
4. Alexa ruft den Skill mit `Messaging.MessageReceived` auf, samt dem Google-Token aus der Kontoverknüpfung. Der Skill holt die Messwerte aus der Tuya Cloud, baut die CSV-Datei und schickt sie per Gmail an dich.
5. Klappt das nicht, merkt sich der Skill den Fehler, Alexa erinnert dich kurz darauf, und Claude erzählt beim nächsten Gespräch, was schiefging.

## Grenzen

- Höchstens 18 offene Aufträge gleichzeitig (Apps Script erlaubt 20 Trigger pro Skript).
- Google führt Trigger meist pünktlich aus, manchmal ein paar Minuten später.
- Kostenlose Kontingente von Apps Script: 20.000 Abrufe externer Dienste und 90 Minuten Laufzeit für Trigger pro Tag. Der Helfer braucht pro Auftrag ein paar Sekunden.
- Gibt Amazon eine Skill-Nachricht dauerhaft zurück (zum Beispiel, weil der Skill deaktiviert wurde), verwirft der Helfer den Auftrag. Bei Störungen versucht er es nach 5 und 10 Minuten noch einmal.
- Nutzt dein Skill eine andere Region als Europa, in den Skripteigenschaften `ALEXA_API` auf `https://api.amazonalexa.com` (Nordamerika) oder `https://api.fe.amazonalexa.com` (Fernost) setzen.

## Änderungen am Skript

Nach einer Änderung an `Code.gs`: *Bereitstellen → Bereitstellungen verwalten → Bearbeiten (Stift) → Version: Neue Version → Bereitstellen*. So bleibt die URL gleich.
