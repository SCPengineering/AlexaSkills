'use strict';

const endConversation = {
  name: 'gespraech_beenden',
  phrase: null,
  description:
    'Beendet das Gespräch nach deiner Antwort (Alexa hört dann nicht mehr zu). Nutzen, wenn der Nutzer sich verabschiedet, ' +
    'sich bedankt und nichts mehr will oder ausdrücklich aufhören möchte.',
  input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async run(input, ctx) {
    ctx.flags.endSession = true;
    return 'Das Gespräch endet nach deiner Antwort. Verabschiede dich in wenigen Worten.';
  },
};

module.exports = [endConversation];
