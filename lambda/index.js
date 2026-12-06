'use strict';

// Einstiegspunkt der Lambda-Funktion (Alexa-hosted Skill oder eigene AWS-Lambda).
require('./src/polyfills');
const { createSkill } = require('./src/skill');

let skill = null;

exports.handler = async (event, context) => {
  if (!skill) skill = createSkill();
  return skill.invoke(event, context);
};
