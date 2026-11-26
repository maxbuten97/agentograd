'use strict';

/** How the relay's programs write time into their logs: they run for days, a line has to say when. */

/** "22.11, 17:01" */
const logTime = () => new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** "31 с", "4 мин": how long something lasted */
const span = ms => (ms < 60e3 ? `${Math.round(ms / 1000)} с` : `${Math.round(ms / 60e3)} мин`);

module.exports = { logTime, span };
