'use strict';

// Einstiegspunkt der Lambda-Funktion (Handler: index.handler).
const { createSkill } = require('./src/skill');

let skill = null;

exports.handler = async (event, context) => {
  if (!skill) skill = createSkill();
  return skill.invoke(event, context);
};
