/**
 * Helfer für den Alexa-Skill "Claude" (Google Apps Script, kostenlos).
 *
 * Ein Alexa-Skill läuft nur, solange jemand mit ihm spricht. Für Aufträge, die später fertig
 * werden, etwa "miss drei Stunden lang den Strom und schick mir die Datei", wartet dieser kleine
 * Dienst bei Google und weckt den Skill zur richtigen Zeit über Alexas Skill Messaging API.
 * Der Skill verschickt die Datei dann selbst.
 *
 * Gespeichert werden nur Auftragsnummer, Zeitpunkt und die anonyme Alexa-Nutzerkennung.
 *
 * Einrichtung: siehe helper/README.md. Skripteigenschaften (Projekteinstellungen):
 *   HELPER_SECRET        dasselbe Geheimnis wie HELPER_SECRET in lambda/.env
 *   ALEXA_CLIENT_ID      Client ID von "Alexa Skill Messaging" (Developer Console, Permissions)
 *   ALEXA_CLIENT_SECRET  Client Secret von "Alexa Skill Messaging"
 *   ALEXA_API            optional, Standard https://api.eu.amazonalexa.com (Europa)
 */

var JOB_PREFIX = 'job_';
var HANDLER = 'runDueJobs';
// Apps Script erlaubt 20 Trigger pro Skript; zwei bleiben als Reserve.
var MAX_JOBS = 18;
var MAX_TRIES = 3;

/** Anfragen vom Skill: ping, schedule, cancel. */
function doPost(e) {
  var request;
  try {
    request = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply_({ ok: false, error: 'Ungültige Anfrage' });
  }
  var secret = PropertiesService.getScriptProperties().getProperty('HELPER_SECRET');
  if (!secret || request.secret !== secret) return reply_({ ok: false, error: 'Nicht berechtigt' });
  if (request.action === 'ping') return reply_({ ok: true });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply_({ ok: false, error: 'Helfer ist beschäftigt' });
  try {
    if (request.action === 'schedule') return reply_(schedule_(request.job));
    if (request.action === 'cancel') return reply_(cancel_(request.id));
    return reply_({ ok: false, error: 'Unbekannte Aktion' });
  } catch (err) {
    return reply_({ ok: false, error: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

/** Zum Prüfen der Web-App-Adresse im Browser. */
function doGet() {
  return ContentService.createTextOutput('Der Claude-Helfer läuft.');
}

function reply_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function jobKeys_(props) {
  return Object.keys(props.getProperties()).filter(function (key) {
    return key.indexOf(JOB_PREFIX) === 0;
  });
}

function schedule_(job) {
  if (!job || !/^[A-Za-z0-9_-]{4,40}$/.test(String(job.id || '')) || !job.userId || !isFinite(Number(job.at))) {
    return { ok: false, error: 'Auftrag unvollständig' };
  }
  var props = PropertiesService.getScriptProperties();
  var key = JOB_PREFIX + job.id;
  if (props.getProperty(key)) return { ok: true, id: job.id };
  if (jobKeys_(props).length >= MAX_JOBS) return { ok: false, error: 'Zu viele offene Aufträge' };
  var at = Math.max(Number(job.at), Date.now() + 60000);
  var trigger = ScriptApp.newTrigger(HANDLER).timeBased().at(new Date(at)).create();
  var data = {};
  Object.keys(job.data || {}).forEach(function (name) {
    data[name] = String(job.data[name]);
  });
  props.setProperty(key, JSON.stringify({ id: job.id, at: at, userId: String(job.userId), data: data, trigger: trigger.getUniqueId(), tries: 0 }));
  return { ok: true, id: job.id, at: at };
}

function cancel_(id) {
  var props = PropertiesService.getScriptProperties();
  var key = JOB_PREFIX + id;
  var raw = props.getProperty(key);
  if (raw) {
    deleteTrigger_(JSON.parse(raw).trigger);
    props.deleteProperty(key);
  }
  return { ok: true };
}

function deleteTrigger_(uniqueId) {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getUniqueId() === uniqueId) ScriptApp.deleteTrigger(trigger);
  });
}

/** Läuft zu den geplanten Zeiten und schickt fällige Aufträge an den Skill. */
function runDueJobs(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var all = props.getProperties();
    var now = Date.now();
    var firedTrigger = e && e.triggerUid ? String(e.triggerUid) : '';
    var keep = {};
    Object.keys(all).forEach(function (key) {
      if (key.indexOf(JOB_PREFIX) !== 0) return;
      var job = JSON.parse(all[key]);
      if (job.at > now + 30000) {
        // Noch nicht fällig. Ist sein Trigger zu früh gelaufen, kommt ein neuer.
        if (job.trigger === firedTrigger) {
          job.trigger = ScriptApp.newTrigger(HANDLER).timeBased().at(new Date(job.at)).create().getUniqueId();
          props.setProperty(key, JSON.stringify(job));
        }
        keep[job.trigger] = true;
        return;
      }
      var result = sendSkillMessage_(job);
      if (result.ok) {
        props.deleteProperty(key);
        return;
      }
      console.warn('Auftrag ' + job.id + ': ' + result.error);
      job.tries += 1;
      if (result.permanent || job.tries >= MAX_TRIES) {
        props.deleteProperty(key);
        return;
      }
      // Später noch einmal versuchen: nach 5, dann 10 Minuten.
      job.at = now + 5 * 60000 * job.tries;
      job.trigger = ScriptApp.newTrigger(HANDLER).timeBased().at(new Date(job.at)).create().getUniqueId();
      keep[job.trigger] = true;
      props.setProperty(key, JSON.stringify(job));
    });
    // Verbrauchte Trigger aufräumen, damit die Grenze von 20 nicht erreicht wird.
    ScriptApp.getProjectTriggers().forEach(function (trigger) {
      if (trigger.getHandlerFunction() === HANDLER && !keep[trigger.getUniqueId()]) ScriptApp.deleteTrigger(trigger);
    });
  } finally {
    lock.releaseLock();
  }
}

/** Zugangstoken für die Skill Messaging API (Login with Amazon, client credentials). */
function accessToken_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('alexa_token');
  if (cached) return cached;
  var props = PropertiesService.getScriptProperties();
  var clientId = props.getProperty('ALEXA_CLIENT_ID');
  var clientSecret = props.getProperty('ALEXA_CLIENT_SECRET');
  if (!clientId || !clientSecret) throw new Error('ALEXA_CLIENT_ID oder ALEXA_CLIENT_SECRET fehlt in den Skripteigenschaften');
  var response = UrlFetchApp.fetch('https://api.amazon.com/auth/o2/token', {
    method: 'post',
    payload: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: 'alexa:skill_messaging' },
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() !== 200) {
    throw new Error('Amazon-Anmeldung fehlgeschlagen (HTTP ' + response.getResponseCode() + '): ' + response.getContentText().slice(0, 200));
  }
  var data = JSON.parse(response.getContentText());
  cache.put('alexa_token', data.access_token, Math.max(60, Math.min(21600, (data.expires_in || 3600) - 120)));
  return data.access_token;
}

function sendSkillMessage_(job) {
  var token;
  try {
    token = accessToken_();
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  var api = (PropertiesService.getScriptProperties().getProperty('ALEXA_API') || 'https://api.eu.amazonalexa.com').replace(/\/+$/, '');
  var response = UrlFetchApp.fetch(api + '/v1/skillmessages/users/' + encodeURIComponent(job.userId), {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ data: job.data, expiresAfterSeconds: 3600 }),
    muteHttpExceptions: true,
  });
  var code = response.getResponseCode();
  if (code >= 200 && code < 300) return { ok: true };
  if (code === 401) CacheService.getScriptCache().remove('alexa_token');
  return {
    ok: false,
    permanent: code >= 400 && code < 500 && code !== 401 && code !== 429,
    error: 'HTTP ' + code + ': ' + response.getContentText().slice(0, 200),
  };
}

/** Im Editor ausführen: prüft die Skripteigenschaften und die Anmeldung bei Amazon. */
function einrichtungTesten() {
  var props = PropertiesService.getScriptProperties();
  ['HELPER_SECRET', 'ALEXA_CLIENT_ID', 'ALEXA_CLIENT_SECRET'].forEach(function (name) {
    if (!props.getProperty(name)) throw new Error(name + ' fehlt in den Skripteigenschaften');
  });
  if (props.getProperty('HELPER_SECRET').length < 16) throw new Error('HELPER_SECRET sollte mindestens 16 Zeichen lang sein');
  CacheService.getScriptCache().remove('alexa_token');
  accessToken_();
  // Legt einmal einen Trigger an und löscht ihn wieder, damit die Berechtigung dafür erteilt ist.
  var trigger = ScriptApp.newTrigger(HANDLER).timeBased().after(3600000).create();
  ScriptApp.deleteTrigger(trigger);
  console.log('Alles bereit: Amazon-Anmeldung klappt, offene Aufträge: ' + jobKeys_(props).length);
}
