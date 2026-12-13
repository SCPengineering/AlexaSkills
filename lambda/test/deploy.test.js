'use strict';

// Betrieb als eigene Lambda-Funktion: Tabellenname, Zeit für Hintergrundaufträge, AWS-SDK im Paket.

const test = require('node:test');
const assert = require('node:assert');
const { buildConfig } = require('../src/config');
const { jobBudgetMs } = require('../src/skill');
const { DynamoStore, createStore } = require('../src/store');

test('in Lambda heißt die Tabelle standardmäßig claude-alexa, lokal gibt es keine', () => {
  assert.strictEqual(buildConfig({}).dynamoTable, '');
  const lambda = buildConfig({ AWS_LAMBDA_FUNCTION_NAME: 'claude-alexa', AWS_REGION: 'eu-west-1' });
  assert.strictEqual(lambda.dynamoTable, 'claude-alexa');
  assert.strictEqual(lambda.dynamoRegion, 'eu-west-1');
  assert.strictEqual(buildConfig({ AWS_LAMBDA_FUNCTION_NAME: 'x', DYNAMODB_TABLE: 'eigene' }).dynamoTable, 'eigene');
  assert.strictEqual(buildConfig({ DYNAMODB_PERSISTENCE_TABLE_NAME: 'alt' }).dynamoTable, 'alt');
  assert.strictEqual(buildConfig({ DYNAMODB_REGION: 'eu-central-1', AWS_REGION: 'eu-west-1' }).dynamoRegion, 'eu-central-1');
});

test('Hintergrundaufträge nutzen das Zeitlimit der Lambda-Funktion', () => {
  const auto = buildConfig({});
  assert.strictEqual(auto.jobBudgetMs, 0);
  const context = { getRemainingTimeInMillis: () => 29800 };
  assert.strictEqual(jobBudgetMs(auto, { context }), 29300);
  assert.strictEqual(jobBudgetMs(auto, { context: { getRemainingTimeInMillis: () => 900000 } }), 120000);
  // Ohne Lambda-Kontext (Tests, Terminal) bleibt es bei den knappen Alexa-Sekunden.
  assert.strictEqual(jobBudgetMs(auto, {}), 6500);
  assert.strictEqual(jobBudgetMs(buildConfig({ JOB_BUDGET_MS: '12000' }), { context }), 12000);
});

test('das AWS-SDK für DynamoDB steckt im Paket', () => {
  const store = new DynamoStore({ tableName: 'claude-alexa', region: 'eu-west-1' });
  assert.strictEqual(typeof store.backend.get, 'function');
  assert.strictEqual(typeof store.backend.put, 'function');
  const silent = { warn() {} };
  assert.ok(createStore(buildConfig({ AWS_LAMBDA_FUNCTION_NAME: 'claude-alexa' }), silent) instanceof DynamoStore);
  assert.strictEqual(createStore(buildConfig({}), silent), null);
});
