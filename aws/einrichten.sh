#!/usr/bin/env bash
# Richtet "Claude für Alexa" in deinem AWS-Konto ein: DynamoDB-Tabelle, Rolle mit Rechten,
# Lambda-Funktion mit dem fertigen Paket und den Alexa-Auslöser mit Skill-ID-Prüfung.
#
# Gedacht für die AWS CloudShell (in der AWS-Konsole oben das Symbol >_). Dort ist die AWS CLI
# schon mit deinem Konto angemeldet. Einfügen und Enter:
#
#   curl -fsSLO https://raw.githubusercontent.com/SCPengineering/AlexaSkills/main/aws/einrichten.sh && bash einrichten.sh
#
# Das Skript fragt nach der Skill-ID und dem API-Schlüssel. Ein weiterer Lauf spielt das neueste
# Paket ein und lässt alles andere stehen; Enter bei einer Frage behält den bisherigen Wert.
#
# Alles landet in der Region der CloudShell. Bei AWS (new) ist das die Region, die AWS deinem
# Projekt zugewiesen hat (in Europa Stockholm), sonst die oben rechts gewählte (empfohlen Irland).
#
# Anpassbar über Umgebungsvariablen: REGION (Standard: Region der CloudShell, sonst eu-west-1),
# NAME (Standard claude-alexa, Name von Funktion und Tabelle), PAKET_URL (woher das Paket kommt).

set -euo pipefail

NAME="${NAME:-claude-alexa}"
PAKET_URL="${PAKET_URL:-https://github.com/SCPengineering/AlexaSkills/releases/latest/download/claude-alexa-skill.zip}"
TEST_USER="amzn1.ask.account.EINRICHTUNGSTEST"

# Regionen, aus denen Alexa eine Lambda-Funktion aufrufen kann (Amazon: "Allowed AWS Lambda regions").
alexa_region() {
  case "$1" in
    us-east-1 | us-east-2 | us-west-1 | us-west-2 | ca-central-1 | sa-east-1 | eu-central-1 | eu-west-1 | \
      eu-west-2 | eu-west-3 | eu-north-1 | me-south-1 | ap-east-1 | ap-south-1 | ap-northeast-1 | \
      ap-northeast-2 | ap-southeast-1 | ap-southeast-2) return 0 ;;
    *) return 1 ;;
  esac
}

schritt() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
hinweis() { printf '  ! %s\n' "$*"; }
abbruch() {
  printf '\n\033[31mAbbruch: %s\033[0m\n' "$*" >&2
  exit 1
}

command -v aws >/dev/null || abbruch "Die AWS CLI fehlt. Das Skript ist für die AWS CloudShell gedacht."
command -v python3 >/dev/null || abbruch "python3 fehlt."
command -v curl >/dev/null || abbruch "curl fehlt."

# Region: ausdrücklich gesetzt, sonst die der CloudShell bzw. der AWS CLI, sonst Irland.
REGION="${REGION:-${AWS_REGION:-${AWS_DEFAULT_REGION:-}}}"
[ -n "$REGION" ] || REGION=$(aws configure get region 2>/dev/null || true)
REGION="${REGION:-eu-west-1}"
alexa_region "$REGION" || abbruch "Alexa kann keine Lambda-Funktion in der Region $REGION aufrufen. \
Wähl oben rechts in der AWS-Konsole Europa (Irland) und öffne die CloudShell dort neu (bei AWS (new) \
vorher die erweiterten Funktionen aktivieren) oder starte mit: REGION=eu-west-1 bash einrichten.sh"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""

# Antworten kommen vom Terminal, auch wenn das Skript selbst über eine Pipe kommt.
{ exec 3<"${EINGABE:-/dev/tty}"; } 2>/dev/null || abbruch "Kein Terminal für die Fragen gefunden. Bitte mit 'bash einrichten.sh' starten."

KONTO=$(aws sts get-caller-identity --query Account --output text 2>/dev/null) ||
  abbruch "Die AWS CLI ist nicht angemeldet. Bitte in der AWS CloudShell ausführen."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chmod 700 "$tmp"

# Liest einen Wert aus einem JSON-Objekt auf stdin ("" wenn er fehlt).
json_wert() { python3 -c 'import json, sys; d = json.load(sys.stdin) or {}; print(d.get(sys.argv[1]) or "")' "$1"; }

printf '\033[1mClaude für Alexa einrichten\033[0m (AWS-Konto %s, Region %s)\n' "$KONTO" "$REGION"

# --- Bisheriger Stand --------------------------------------------------------------------------
FUNKTION_DA=0
BISHER='{}'
if aws lambda get-function --function-name "$NAME" >/dev/null 2>&1; then
  FUNKTION_DA=1
  BISHER=$(aws lambda get-function-configuration --function-name "$NAME" --query 'Environment.Variables' --output json)
  [ "$BISHER" = "null" ] && BISHER='{}'
  printf 'Die Funktion %s gibt es schon. Sie bekommt das neueste Paket; Enter behält bisherige Werte.\n' "$NAME"
fi
bisher() { printf '%s' "$BISHER" | json_wert "$1"; }

# --- Fragen ------------------------------------------------------------------------------------
frage() { # frage "Text" "bisheriger Wert" [geheim] -> Antwort auf stdout
  local text=$1 alt=$2 geheim=${3:-} antwort
  if [ -n "$alt" ] && [ -n "$geheim" ]; then
    text="$text [Enter = bisherigen behalten]"
  elif [ -n "$alt" ]; then
    text="$text [Enter = $alt]"
  fi
  local gelesen=0
  if [ -n "$geheim" ]; then
    read -r -s -u 3 -p "$text: " antwort && gelesen=1
    printf '\n' >&2
  else
    read -r -u 3 -p "$text: " antwort && gelesen=1
  fi
  antwort=$(printf '%s' "${antwort:-}" | tr -d '[:space:]' | head -c 400)
  # Ende der Eingabe ohne Antwort: abbrechen statt endlos fragen.
  [ "$gelesen" = 1 ] || [ -n "$antwort" ] || [ -n "$alt" ] || return 1
  printf '%s' "${antwort:-$alt}"
}

echo
while :; do
  SKILL_ID=$(frage "Skill-ID aus der Alexa-Konsole (Build > Endpoint, beginnt mit amzn1.ask.skill.)" "$(bisher ALEXA_SKILL_ID)") ||
    abbruch "Keine Skill-ID eingegeben."
  case "$SKILL_ID" in
    amzn1.ask.skill.?*) break ;;
    *) hinweis "Das sieht nicht nach einer Skill-ID aus. Sie beginnt mit amzn1.ask.skill." ;;
  esac
done
while :; do
  API_KEY=$(frage "Claude-API-Schlüssel (sk-ant-..., die Eingabe bleibt unsichtbar)" "$(bisher ANTHROPIC_API_KEY)" geheim) ||
    abbruch "Kein API-Schlüssel eingegeben."
  case "$API_KEY" in
    sk-ant-?*) break ;;
    *) hinweis "Der Schlüssel beginnt mit sk-ant-. Kopier ihn aus der Claude Console oder deinem Passwortmanager." ;;
  esac
done
# Vorname und Ort lassen Leerzeichen zu, deshalb ohne frage().
read_frei() { # read_frei "Text" "bisheriger Wert"
  local text=$1 alt=$2 antwort
  [ -n "$alt" ] && text="$text [Enter = $alt]"
  read -r -u 3 -p "$text: " antwort || true
  printf '%s' "${antwort:-$alt}" | head -c 100
}
USER_NAME_NEU=$(read_frei "Dein Vorname (optional, sonst aus dem Amazon-Konto)" "$(bisher USER_NAME)")
HOME_CITY_NEU=$(read_frei "Dein Ort fürs Wetter (optional, sonst aus der Geräteadresse)" "$(bisher HOME_CITY)")

# --- 1. Paket ----------------------------------------------------------------------------------
schritt "1/7 Paket herunterladen"
curl -fsSL --retry 3 -o "$tmp/paket.zip" "$PAKET_URL" || abbruch "Das Paket ist nicht erreichbar: $PAKET_URL"
ok "$(du -h "$tmp/paket.zip" | cut -f1) geladen"

# --- 2. Tabelle --------------------------------------------------------------------------------
schritt "2/7 DynamoDB-Tabelle $NAME"
if SCHLUESSEL=$(aws dynamodb describe-table --table-name "$NAME" --query 'Table.KeySchema[0].AttributeName' --output text 2>/dev/null); then
  [ "$SCHLUESSEL" = "id" ] || abbruch "Die Tabelle $NAME hat den Schlüssel '$SCHLUESSEL' statt 'id'. Bitte löschen oder mit NAME=... einen anderen Namen wählen."
  ok "gibt es schon"
else
  aws dynamodb create-table --table-name "$NAME" \
    --attribute-definitions AttributeName=id,AttributeType=S \
    --key-schema AttributeName=id,KeyType=HASH \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$NAME"
  ok "angelegt (Abrechnung pro Zugriff)"
fi
TABELLE_ARN=$(aws dynamodb describe-table --table-name "$NAME" --query 'Table.TableArn' --output text)

# --- 3. Rolle ----------------------------------------------------------------------------------
schritt "3/7 Rolle und Rechte"
if [ "$FUNKTION_DA" = 1 ]; then
  ROLLE_ARN=$(aws lambda get-function-configuration --function-name "$NAME" --query Role --output text)
  ROLLE=${ROLLE_ARN##*/}
  ok "Rolle der Funktion: $ROLLE"
else
  ROLLE="$NAME-role"
  if ROLLE_ARN=$(aws iam get-role --role-name "$ROLLE" --query 'Role.Arn' --output text 2>/dev/null); then
    ok "Rolle $ROLLE gibt es schon"
  else
    cat >"$tmp/vertrauen.json" <<'JSON'
{"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"}, "Action": "sts:AssumeRole"}]}
JSON
    ROLLE_ARN=$(aws iam create-role --role-name "$ROLLE" --assume-role-policy-document "file://$tmp/vertrauen.json" \
      --description "Lambda-Funktion $NAME (Claude fuer Alexa)" --query 'Role.Arn' --output text)
    ok "Rolle $ROLLE angelegt"
  fi
fi
aws iam attach-role-policy --role-name "$ROLLE" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
cat >"$tmp/tabelle.json" <<JSON
{"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": ["dynamodb:GetItem", "dynamodb:PutItem"], "Resource": "$TABELLE_ARN"}]}
JSON
aws iam put-role-policy --role-name "$ROLLE" --policy-name "$NAME-dynamodb" --policy-document "file://$tmp/tabelle.json"
ok "darf Logs schreiben und die Tabelle lesen und schreiben"

# --- 4. Funktion -------------------------------------------------------------------------------
schritt "4/7 Lambda-Funktion $NAME"
# Bisherige Umgebungsvariablen bleiben (zum Beispiel Tuya), die neuen Werte kommen darüber.
printf '%s' "$BISHER" | NEU_ANTHROPIC_API_KEY="$API_KEY" NEU_ALEXA_SKILL_ID="$SKILL_ID" \
  NEU_USER_NAME="$USER_NAME_NEU" NEU_HOME_CITY="$HOME_CITY_NEU" python3 -c '
import json, os, sys
variablen = json.load(sys.stdin) or {}
for name in ("ANTHROPIC_API_KEY", "ALEXA_SKILL_ID", "USER_NAME", "HOME_CITY"):
    wert = os.environ.get("NEU_" + name, "").strip()
    if wert:
        variablen[name] = wert
with open(sys.argv[1], "w") as datei:
    json.dump({"Variables": variablen}, datei)
' "$tmp/umgebung.json"
chmod 600 "$tmp/umgebung.json"

if [ "$FUNKTION_DA" = 0 ]; then
  # Eine frisch angelegte Rolle kann Lambda erst nach ein paar Sekunden übernehmen.
  for versuch in $(seq 1 12); do
    if aws lambda create-function --function-name "$NAME" --runtime nodejs24.x --handler index.handler \
      --role "$ROLLE_ARN" --zip-file "fileb://$tmp/paket.zip" --memory-size 512 --timeout 30 \
      --environment "file://$tmp/umgebung.json" --description "Claude fuer Alexa" >/dev/null 2>"$tmp/fehler.txt"; then
      break
    fi
    if grep -q "cannot be assumed" "$tmp/fehler.txt" && [ "$versuch" -lt 12 ]; then
      sleep 5
    else
      cat "$tmp/fehler.txt" >&2
      abbruch "Die Funktion ließ sich nicht anlegen."
    fi
  done
  aws lambda wait function-active-v2 --function-name "$NAME"
  ok "angelegt: Node.js 24, 512 MB, 30 Sekunden"
else
  aws lambda update-function-code --function-name "$NAME" --zip-file "fileb://$tmp/paket.zip" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$NAME"
  aws lambda update-function-configuration --function-name "$NAME" --runtime nodejs24.x --handler index.handler \
    --memory-size 512 --timeout 30 --environment "file://$tmp/umgebung.json" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$NAME"
  ok "neues Paket und Einstellungen eingespielt"
fi
FUNKTION_ARN=$(aws lambda get-function-configuration --function-name "$NAME" --query FunctionArn --output text)

# --- 5. Auslöser -------------------------------------------------------------------------------
schritt "5/7 Alexa-Auslöser"
aws lambda remove-permission --function-name "$NAME" --statement-id alexa-skill >/dev/null 2>&1 || true
aws lambda add-permission --function-name "$NAME" --statement-id alexa-skill --action lambda:InvokeFunction \
  --principal alexa-appkit.amazon.com --event-source-token "$SKILL_ID" >/dev/null
ok "nur dein Skill darf die Funktion aufrufen"

# --- 6. Logs -----------------------------------------------------------------------------------
schritt "6/7 Logs"
aws logs create-log-group --log-group-name "/aws/lambda/$NAME" >/dev/null 2>&1 || true
if aws logs put-retention-policy --log-group-name "/aws/lambda/$NAME" --retention-in-days 30 >/dev/null 2>&1; then
  ok "werden nach 30 Tagen gelöscht"
else
  hinweis "Aufbewahrung der Logs ließ sich nicht setzen (nicht schlimm)"
fi

# --- 7. Test -----------------------------------------------------------------------------------
schritt "7/7 Test"
ereignis() { # ereignis start|frage -> Alexa-Anfrage wie vom Echo
  python3 - "$SKILL_ID" "$TEST_USER" "$1" <<'PY'
import datetime, json, sys, uuid
skill, user_id, art = sys.argv[1:4]
jetzt = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
app = {"applicationId": skill}
user = {"userId": user_id}
anfrage = {"type": "LaunchRequest", "requestId": "amzn1.echo-api.request." + str(uuid.uuid4()), "timestamp": jetzt, "locale": "de-DE"}
if art == "frage":
    slot = {"name": "anfrage", "value": "wie spät ist es", "confirmationStatus": "NONE"}
    anfrage.update(type="IntentRequest", dialogState="COMPLETED",
                   intent={"name": "ChatIntent", "confirmationStatus": "NONE", "slots": {"anfrage": slot}})
print(json.dumps({
    "version": "1.0",
    "session": {"new": True, "sessionId": "amzn1.echo-api.session.einrichtungstest", "application": app, "user": user, "attributes": {}},
    "context": {"System": {"application": app, "user": user, "device": {"deviceId": "einrichtungstest", "supportedInterfaces": {}},
                           "apiEndpoint": "https://api.eu.amazonalexa.com", "apiAccessToken": "einrichtungstest"}},
    "request": anfrage,
}))
PY
}
aufrufen() { # aufrufen start|frage -> gesprochene Antwort; Log in $tmp/log.txt
  ereignis "$1" >"$tmp/anfrage.json"
  aws lambda invoke --function-name "$NAME" --cli-binary-format raw-in-base64-out \
    --cli-read-timeout 60 --payload "file://$tmp/anfrage.json" --log-type Tail \
    --query LogResult --output text "$tmp/antwort.json" | base64 -d >"$tmp/log.txt" 2>/dev/null || true
  python3 - "$tmp/antwort.json" <<'PY'
import json, re, sys
try:
    antwort = json.load(open(sys.argv[1]))
except Exception as fehler:
    print("FEHLER: keine Antwort (%s)" % fehler)
    sys.exit(0)
if isinstance(antwort, dict) and antwort.get("errorMessage"):
    print("FEHLER: %s: %s" % (antwort.get("errorType", ""), antwort["errorMessage"]))
    sys.exit(0)
sprache = ((antwort or {}).get("response") or {}).get("outputSpeech") or {}
text = sprache.get("ssml") or sprache.get("text") or ""
print(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text)).strip() or "FEHLER: leere Antwort")
PY
}

START=$(aufrufen start)
case "$START" in FEHLER*) cat "$tmp/log.txt" >&2 || true; abbruch "Die Funktion antwortet nicht richtig: $START" ;; esac
ok "Funktion antwortet: \"$START\""
if grep -q "Zustand konnte nicht" "$tmp/log.txt"; then
  sleep 10 # Neue Rechte brauchen manchmal ein paar Sekunden.
  aufrufen start >/dev/null
fi
if grep -q "Zustand konnte nicht" "$tmp/log.txt"; then
  hinweis "Die Funktion kommt nicht an die Tabelle. In ein paar Minuten das Skript noch einmal starten."
else
  ok "Tabelle erreichbar"
fi

FRAGE=$(aufrufen frage)
if grep -q "Zustand konnte nicht" "$tmp/log.txt"; then
  hinweis "Die Funktion konnte nicht in die Tabelle schreiben. In ein paar Minuten das Skript noch einmal starten."
fi
aws dynamodb delete-item --table-name "$NAME" --key "{\"id\": {\"S\": \"$TEST_USER\"}}" >/dev/null 2>&1 || true
case "$FRAGE" in
  FEHLER*) cat "$tmp/log.txt" >&2 || true; abbruch "Die Testfrage ging schief: $FRAGE" ;;
esac
printf '  Testfrage "wie spät ist es", Antwort: "%s"\n' "$FRAGE"
case "$FRAGE" in
  *Guthaben* | *API-Schlüssel* | *Workspace* | *Zugriff\ ab*)
    hinweis "Claude ist noch nicht erreichbar, die Antwort sagt warum. Danach das Skript noch einmal starten." ;;
  *) ok "Claude antwortet" ;;
esac

# --- Fertig ------------------------------------------------------------------------------------
printf '\n\033[1mFertig.\033[0m Jetzt in der Alexa-Konsole unter Build > Endpoint bei "Default Region" diese ARN eintragen und Save klicken:\n\n  %s\n\n' "$FUNKTION_ARN"
printf 'Weitere Einstellungen (Tuya, Home Assistant, Helfer) trägst du in der Lambda-Funktion unter\nKonfiguration > Umgebungsvariablen ein. Ein neuer Lauf dieses Skripts lässt sie stehen.\n'
