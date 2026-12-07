'use strict';

// Dauerhafter Speicher pro Alexa-Nutzer (Gesprächsverlauf, gemerkte Fakten, Profil).
// Alexa-hosted Skills bringen eine DynamoDB-Tabelle mit (Partition-Key "id", wie beim
// ASK-SDK-Adapter). Das AWS-SDK steckt bereits in der Lambda-Laufzeit: Node.js 16 hat
// aws-sdk v2, ab Node.js 18 gibt es @aws-sdk v3. Deshalb steht es nicht in package.json.

class MemoryStore {
  constructor() {
    this.items = new Map();
  }

  async get(id) {
    const item = this.items.get(id);
    return item ? JSON.parse(item) : null;
  }

  async put(id, attributes) {
    this.items.set(id, JSON.stringify(attributes));
  }
}

function loadDynamoBackend(region) {
  try {
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
    const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
      marshallOptions: { removeUndefinedValues: true, convertEmptyValues: false },
    });
    return {
      get: (params) => doc.send(new GetCommand(params)),
      put: (params) => doc.send(new PutCommand(params)),
    };
  } catch (errV3) {
    try {
      // eslint-disable-next-line global-require, import/no-extraneous-dependencies
      const AWS = require('aws-sdk');
      const doc = new AWS.DynamoDB.DocumentClient({ region, convertEmptyValues: false });
      return {
        get: (params) => doc.get(params).promise(),
        put: (params) => doc.put(params).promise(),
      };
    } catch (errV2) {
      return null;
    }
  }
}

class DynamoStore {
  constructor({ tableName, region, backend }) {
    this.tableName = tableName;
    this.backend = backend || loadDynamoBackend(region);
    if (!this.backend) throw new Error('Kein AWS-SDK für DynamoDB gefunden');
  }

  async get(id) {
    const result = await this.backend.get({ TableName: this.tableName, Key: { id } });
    return (result && result.Item && result.Item.attributes) || null;
  }

  async put(id, attributes) {
    // JSON-Rundreise entfernt undefined-Werte und Klasseninstanzen.
    const clean = JSON.parse(JSON.stringify(attributes));
    await this.backend.put({ TableName: this.tableName, Item: { id, attributes: clean } });
  }
}

function createStore(config, log = console) {
  if (!config.dynamoTable) return null;
  try {
    return new DynamoStore({ tableName: config.dynamoTable, region: config.dynamoRegion });
  } catch (err) {
    log.warn(`DynamoDB nicht verfügbar, nutze Sitzungsspeicher: ${err.message}`);
    return null;
  }
}

module.exports = { DynamoStore, MemoryStore, createStore };
