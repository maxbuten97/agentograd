/**
 * The command that connects a computer to a person's town: it fetches the collector from this
 * relay and starts it with the person's code. Shown by the bot and by the Mini App alike.
 */

/**
 * @param publicUrl address of this relay
 * @param code the person's collector code
 */
function pairingCommands(publicUrl: string, code: string): {code: string, windows: string, unix: string} {
  const address = `${publicUrl}/collector.js`;
  return {
    code,
    windows: `irm ${address} | node - --code ${code}`,
    unix: `curl -fsSL ${address} | node - --code ${code}`,
  };
}

export { pairingCommands };
