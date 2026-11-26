'use strict';

/**
 * The command that connects a computer to a person's town: it fetches the collector from this
 * relay and starts it with the person's code. Shown by the bot and by the Mini App alike.
 */

/**
 * @param {string} publicUrl address of this relay
 * @param {string} code the person's collector code
 * @returns {{code: string, windows: string, unix: string}}
 */
function pairingCommands(publicUrl, code) {
  const address = `${publicUrl}/collector.js`;
  return {
    code,
    windows: `irm ${address} | node - --code ${code}`,
    unix: `curl -fsSL ${address} | node - --code ${code}`,
  };
}

module.exports = { pairingCommands };
