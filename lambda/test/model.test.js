'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { SCOPES } = require('../src/alexa-api');

const root = path.join(__dirname, '..', '..', 'skill-package');
const model = JSON.parse(fs.readFileSync(path.join(root, 'interactionModels', 'custom', 'de-DE.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'skill.json'), 'utf8')).manifest;
const skillSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'skill.js'), 'utf8');
const language = model.interactionModel.languageModel;

test('Aufrufname ist "claude"', () => {
  assert.strictEqual(language.invocationName, 'claude');
});

test('jeder Intent im Code steht im Sprachmodell und umgekehrt', () => {
  const inModel = new Set(language.intents.map((intent) => intent.name));
  const inCode = new Set([...skillSource.matchAll(/'((?:AMAZON\.)?[A-Z][A-Za-z]+Intent)'/g)].map((match) => match[1]));
  for (const name of inCode) assert.ok(inModel.has(name), `${name} fehlt im Sprachmodell`);
  for (const name of inModel) assert.ok(inCode.has(name), `${name} wird im Code nicht behandelt`);
});

test('ChatIntent fängt jede Äußerung im Slot "anfrage"', () => {
  const chat = language.intents.find((intent) => intent.name === 'ChatIntent');
  assert.deepStrictEqual(chat.samples, ['{anfrage}']);
  assert.strictEqual(chat.slots[0].name, 'anfrage');
});

test('Beispielsätze sind gültig und eindeutig', () => {
  const seen = new Map();
  for (const intent of language.intents) {
    for (const sample of intent.samples || []) {
      assert.match(sample, /^[a-zäöüß {}.'-]+$/, `${intent.name}: "${sample}"`);
      assert.strictEqual(sample, sample.toLowerCase());
      assert.ok(!seen.has(sample), `"${sample}" doppelt in ${seen.get(sample)} und ${intent.name}`);
      seen.set(sample, intent.name);
      for (const slot of sample.match(/\{(\w+)\}/g) || []) {
        const name = slot.slice(1, -1);
        assert.ok((intent.slots || []).some((s) => s.name === name), `${intent.name}: Slot ${name} nicht definiert`);
      }
    }
  }
});

test('Manifest: deutsch, Berechtigungen für alle genutzten Alexa-APIs', () => {
  assert.ok(manifest.publishingInformation.locales['de-DE']);
  const permissions = new Set((manifest.permissions || []).map((p) => p.name));
  for (const scope of Object.values(SCOPES)) assert.ok(permissions.has(scope), `${scope} fehlt im Manifest`);
  assert.ok(manifest.apis.custom);
  for (const phrase of manifest.publishingInformation.locales['de-DE'].examplePhrases) {
    assert.match(phrase, /^Alexa, /);
  }
});
