'use strict';

/** Alexa-Berechtigung fehlt (z. B. Erinnerungen). Für Erinnerungen und Timer fragt Alexa per Stimme nach. */
class PermissionRequiredError extends Error {
  constructor(scope, label) {
    super(`Berechtigung fehlt: ${label || scope}`);
    this.name = 'PermissionRequiredError';
    this.scope = scope;
    this.label = label || scope;
  }
}

/** Kein Google-Konto verknüpft oder die Verknüpfung ist abgelaufen. */
class AccountLinkRequiredError extends Error {
  constructor(message) {
    super(message || 'Kein Google-Konto verknüpft');
    this.name = 'AccountLinkRequiredError';
  }
}

/** Ungültige Eingabe vom Modell; die Meldung geht als Werkzeugfehler an Claude zurück. */
class ToolInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolInputError';
  }
}

/** Ein Dienst (z. B. Tuya oder Home Assistant) meldet einen Fehler mit verständlicher Meldung. */
class ServiceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ServiceError';
  }
}

module.exports = { AccountLinkRequiredError, PermissionRequiredError, ServiceError, ToolInputError };
