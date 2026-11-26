'use strict';

/**
 * A program of the project that another one started lives as long as its starter does. (The keeper
 * starts the town, the tunnel and the collector; the tunnel starts the relay.) Windows does not end
 * the children of a program that is closed, so each of them ends itself: when the channel to its
 * starter closes, and when it is told over that channel to stop.
 * A program started by hand has no such channel: nothing ever comes over it, and nothing here concerns it.
 */

/** What a starter says over the channel to have a program stop in good order. */
const STOP = 'shutdown';

/**
 * @param {() => void} stop saves what there is to save and ends this program; may be called more than once
 */
function endWithStarter(stop) {
  process.on('message', message => {
    if (message === STOP) stop();
  });
  process.on('disconnect', stop);
}

module.exports = { endWithStarter, STOP };
