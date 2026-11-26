'use strict';

/**
 * The switchboard of the relay: the latest report of every person's computers, and who is
 * watching. Everything is keyed by Telegram user id, and a watcher only ever receives the
 * entry of its own id: this is what keeps people's towns apart.
 * Held in memory only.
 */

const { noWork, addWork } = require('../server/day');

/** @import { Fact, DayReport, Weather } from '../types/facts' */

/**
 * What is kept of one computer of a person: its latest report.
 * @typedef {object} Machine
 * @property {string} id
 * @property {Fact[]} agents
 * @property {DayReport|null} day its totals of the day
 * @property {Weather|null} weather the weather of its city
 * @property {string|null} place the name of that city, when the person lets it be told
 * @property {boolean} letters whether letters to its agents are taken there
 * @property {number} receivedAt when the report came, on the relay's clock
 */

class Hub {
  /**
   * @param {{offlineMs: number, keepMs: number, maxViewersPerUser: number, maxMachinesPerUser: number}} limits
   */
  constructor(limits) {
    this.limits = limits;
    /** userId -> { machines: Map<machineId, {id, agents, day, weather, place, letters, receivedAt}>, viewers: Set<function>, online: boolean } */
    this.entries = new Map();
  }

  entry(userId) {
    let entry = this.entries.get(userId);
    if (!entry) {
      entry = { machines: new Map(), viewers: new Set(), online: false };
      this.entries.set(userId, entry);
    }
    return entry;
  }

  /**
   * Stores a report from one of a person's computers and shows it to whoever is watching.
   * @param {object} [also] what the computer reports besides its agents
   * @param {DayReport|null} [also.day] its totals of the day
   * @param {Weather|null} [also.weather] the weather of its city
   * @param {string|null} [also.place] the name of that city, when the person lets it be told
   * @param {boolean} [also.letters] whether letters to its agents are taken there
   */
  accept(userId, machineId, agents, now, { day = null, weather = null, place = null, letters = false } = {}) {
    const entry = this.entry(userId);
    entry.machines.delete(machineId); // re-inserted below, so the map stays ordered from the oldest report to the newest
    entry.machines.set(machineId, { id: machineId, agents, day, weather, place, letters: letters === true, receivedAt: now });
    while (entry.machines.size > this.limits.maxMachinesPerUser) entry.machines.delete(entry.machines.keys().next().value);
    entry.online = true;
    this.publish(userId, now);
  }

  /**
   * @returns {{agents: Fact[], day: DayReport|null, weather: Weather|null,
   *            place: string|null, collector: {online: boolean, seenAt: number|null}}} what a person's town shows
   */
  view(userId, now) {
    const entry = this.entries.get(userId);
    const machines = entry ? [...entry.machines.values()] : [];
    const seenAt = machines.length ? Math.max(...machines.map(machine => machine.receivedAt)) : null;
    // One computer can come back under a new machine id (its settings were removed), while its old
    // report is still kept: an agent that several reports mention is taken from the newest one.
    // (Sheets are told apart by their id; the hub does not look at anything else in them.)
    const idOf = fact => (fact && typeof fact === 'object' ? fact.id : undefined);
    const newestWith = new Map();
    for (const machine of machines) {
      for (const fact of machine.agents) newestWith.set(idOf(fact), machine); // machines go from the oldest report to the newest
    }
    const agents = [];
    const shown = new Set();
    for (const machine of machines) {
      for (const fact of machine.agents) {
        const id = idOf(fact);
        if (id !== undefined) {
          if (newestWith.get(id) !== machine || shown.has(id)) continue;
          shown.add(id);
        }
        agents.push(fact);
      }
    }
    // the weather and the name of its city are of one computer: the name is never put to another's weather
    const weathered = this.weatherOf(machines);
    return {
      agents,
      day: this.dayOf(machines, now),
      weather: weathered && weathered.weather,
      place: weathered && weathered.place,
      collector: { online: seenAt !== null && now - seenAt <= this.limits.offlineMs, seenAt },
    };
  }

  /**
   * The computer an agent of a person is on: the one whose report shows it (the newest of them, as
   * in `view`: a computer can come back under a new id while its old report is still kept).
   * @returns {{machine: string, online: boolean, letters: boolean, fact: Fact}|null} `online`: that computer
   *          reports now; `letters`: it takes letters; null when no report shows such an agent
   */
  computerOf(userId, agentId, now) {
    const entry = this.entries.get(userId);
    let found = null;
    // (machines go from the oldest report to the newest: the last one that shows the agent stands)
    for (const machine of entry ? entry.machines.values() : []) {
      const fact = machine.agents.find(agent => agent && typeof agent === 'object' && agent.id === agentId);
      if (fact) found = { machine: machine.id, online: now - machine.receivedAt <= this.limits.offlineMs, letters: machine.letters, fact };
    }
    return found;
  }

  /** Whether any computer of a person that reports now takes letters. */
  takesLetters(userId, now) {
    const entry = this.entries.get(userId);
    return Boolean(entry) && [...entry.machines.values()].some(machine => machine.letters && now - machine.receivedAt <= this.limits.offlineMs);
  }

  /**
   * The weather of a person's town: the one observed last. Computers in different cities report
   * observations of the same moment, so between those the choice must not depend on which of them
   * reported last, or the weather would flip with every report: the computer with the smaller id wins.
   * @param {Machine[]} machines
   * @returns {Machine|null} the computer whose weather it is (its `weather`, and its `place` if it tells one)
   */
  weatherOf(machines) {
    let chosen = null;
    for (const machine of machines) {
      if (!machine.weather) continue;
      const later = chosen === null || machine.weather.at > chosen.weather.at;
      if (later || (machine.weather.at === chosen.weather.at && machine.id < chosen.id)) chosen = machine;
    }
    return chosen;
  }

  /**
   * The totals of the day across a person's computers, each computer counted once:
   *   - every computer reports its own calendar day: one that reports now counts whatever its day is
   *     called (a server on another time zone), one that has fallen silent counts only if its report
   *     is of the latest date (yesterday's report of a computer that was switched off is not today's);
   *   - one computer can come back under a new machine id (its settings were removed) while its old
   *     report is still kept: reports that share a session are of one computer, and the newest stands.
   * The rows of all of them, and the work they did not list, added together.
   * @returns {DayReport|null} `date` is the latest of their dates
   */
  dayOf(machines, now) {
    const dated = machines.filter(machine => machine.day);
    if (!dated.length) return null;
    const date = dated.map(machine => machine.day.date).sort().pop();
    const rows = [];
    const rest = { sessions: 0, ...noWork() };
    const seen = new Set();
    // machines go from the oldest report to the newest: the newest are taken first
    for (const machine of [...dated].reverse()) {
      const reporting = now - machine.receivedAt <= this.limits.offlineMs;
      if (machine.day.date !== date && !reporting) continue;
      const ids = machine.day.sessions.map(row => row.id);
      if (ids.some(id => seen.has(id))) continue; // the same computer, under an id it had before
      for (const id of ids) seen.add(id);
      rows.push(...machine.day.sessions);
      rest.sessions += machine.day.rest.sessions;
      addWork(rest, machine.day.rest);
    }
    return { date, sessions: rows, rest };
  }

  /**
   * @param {(view: object) => void} listener called with the new view whenever it changes
   * @returns {(() => void)|null} unsubscribe, or null when this person already has too many watchers
   */
  watch(userId, listener) {
    const entry = this.entry(userId);
    if (entry.viewers.size >= this.limits.maxViewersPerUser) return null;
    entry.viewers.add(listener);
    return () => entry.viewers.delete(listener);
  }

  isWatched(userId) {
    const entry = this.entries.get(userId);
    return Boolean(entry && entry.viewers.size);
  }

  publish(userId, now) {
    const entry = this.entries.get(userId);
    if (!entry || !entry.viewers.size) return;
    const view = this.view(userId, now);
    for (const listener of entry.viewers) {
      try {
        listener(view);
      } catch (err) {
        // one window that cannot be written to must not leave the other windows, or other people, without news
        console.error('[ретранслятор] одно из окон не получило обновление:', err);
      }
    }
  }

  /** Drops reports that are too old and tells watchers when their view changed without a new report. */
  sweep(now) {
    for (const [userId, entry] of this.entries) {
      let dropped = false;
      for (const [machineId, machine] of entry.machines) {
        if (now - machine.receivedAt <= this.limits.keepMs) continue;
        entry.machines.delete(machineId);
        dropped = true;
      }
      const online = this.view(userId, now).collector.online;
      if (online !== entry.online || dropped) {
        entry.online = online;
        this.publish(userId, now);
      }
      if (!entry.machines.size && !entry.viewers.size) this.entries.delete(userId);
    }
  }

  forget(userId) {
    const entry = this.entries.get(userId);
    if (!entry) return;
    entry.machines.clear();
    entry.online = false;
    this.publish(userId, Date.now());
  }

  /** Everybody with a stored report, for the notifier. */
  *reports(now) {
    for (const userId of this.entries.keys()) yield [userId, this.view(userId, now)];
  }

  counts(now) {
    let online = 0;
    let viewers = 0;
    for (const [userId, entry] of this.entries) {
      if (this.view(userId, now).collector.online) online++;
      viewers += entry.viewers.size;
    }
    return { online, viewers };
  }
}

module.exports = { Hub };
