/** Агентоград: wires the data source, the director, the renderer and the input together. */

import { TIERS, LAYOUT, PREFS_KEY } from './config.ts';
import { Renderer } from './render.ts';
import { Director } from './sim/director.ts';
import { StreamSource } from './data/stream.ts';
import { DemoSource } from './data/demo.ts';
import { Hud } from './ui/hud.ts';
import { bootOf } from './ui/boot.ts';
import { Camera } from './ui/camera.ts';
import { sceneLines, townNotice, weatherHelp } from './ui/notices.ts';
import { MACHINES, machineOf } from './gfx/machines.ts';
import { Sound } from './sfx/sound.ts';
import { roomNamed, roomBox } from './world/map.ts';
import { summarizeDay } from './sim/daybook.ts';
import { sessionsAtWork } from './sim/presence.ts';
import { airOf, freshReport, skyHour, townClock } from './sim/weather.ts';
import { signInData, prepareWindow, buzz, PairingSheet } from './tg/miniapp.ts';
import { SetupSheet } from './ui/setup.ts';
import type { Action, HudModel } from './ui/hud.ts';
import type { Box } from './world/map.ts';

/**
 * A part of the page by the name its markup gives it (index.html, tg.html). The markup has it: where
 * it does not, that is a mistake of the markup, and is said as one at once.
 */
function partOfPage(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the page has no element called "${id}"`);
  return found;
}

/** (the element the markup calls `screen` is the canvas the town is drawn on) */
const canvas = partOfPage('screen') as HTMLCanvasElement;
const roster = partOfPage('roster');
const hud = new Hud();

/** The same page serves two places: this computer (index.html) and Telegram (tg.html, behind the relay). */
const inTelegram = document.body.dataset.source === 'telegram';
/** Fingers need bigger targets than a mouse pointer. */
const touch = window.matchMedia('(pointer: coarse)').matches;

const signIn = inTelegram ? signInData() : '';
const pairing = inTelegram ? new PairingSheet(partOfPage('pairing'), signIn) : null;
/**
 * The sheet of the page, opened by its button: in Telegram «ПК», how to connect a computer
 * (tg/miniapp.ts); in the town of the computer itself the cog-wheel, its settings (ui/setup.ts).
 */
const sheet = pairing || new SetupSheet(partOfPage('setup'));
if (inTelegram) prepareWindow();

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

/** Preferences survive reloads when the browser lets us store them; the app works without. */
function loadPrefs() {
  try {
    const saved = localStorage.getItem(PREFS_KEY);
    return (saved && JSON.parse(saved)) || {};
  } catch (err) {
    return {}; // storage blocked or holding something that is not ours: start from defaults
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ styleId: state.styleId, crt: state.crt, zoom: state.zoom, sound: state.sound }));
  } catch (err) {
    // storage is unavailable (private window): the choice simply lasts until the page closes
  }
}

const prefs = loadPrefs();
const params = new URLSearchParams(location.search);

const state = {
  /** the name of the machine the town is shown on, as the preferences keep it (see `machine`) */
  styleId: machineOf(prefs.styleId).id as string,
  crt: prefs.crt !== false,
  /** the person wants sound; whether it plays is up to the browser until they press something (see wakeSound) */
  sound: prefs.sound === true,
  /** user's zoom steps on top of the automatic scale */
  zoom: Number.isInteger(prefs.zoom) ? prefs.zoom : 0,
  demo: params.has('demo'),
  /** the time of the day the sky is held at; 'auto': at none, it follows the clock (see TIME_MODES) */
  timeMode: 'auto' as HudModel['timeMode'],
  /** where the pointer rests on the picture, in game pixels; null when it is elsewhere or is dragging the town */
  pointer: null as {x: number, y: number}|null,
  /** what is under the pointer, worked out for every frame (the town moves under a pointer that does not) */
  hoverId: null as string|null,
  /** the place of the town the pointer is over, if it is one that can be clicked (see PLACES) */
  hoverPlace: null as Place|null,
  /** physical screen pixels per game pixel */
  scale: 1,
  /** CSS pixels per game pixel */
  pixel: 1,
  /** where the actors were drawn in the latest picture, in screen pixels (Renderer.draw) */
  hits: [] as ReturnType<Renderer['draw']>,
};

/** Under this name the visit remembers that its machine has been switched on. */
const BOOTED_KEY = 'agentograd.booted';

/** Whether this is the first time the page is loaded in this visit (a tab, or a window of the town's own). */
function firstLoadOfVisit() {
  try {
    if (sessionStorage.getItem(BOOTED_KEY)) return false;
    sessionStorage.setItem(BOOTED_KEY, '1');
    return true;
  } catch (err) {
    return true; // nothing can be remembered here: every load is a first one
  }
}

/**
 * The machine is switched on once a visit: for a moment its screen shows that, and not yet the town
 * (ui/boot.ts). Not in Telegram, where the town is opened for a glance many times a day; and not
 * for whoever has asked their system for less motion.
 * `since`: when it was switched on, by the clock of the pictures (null until the first picture).
 */
let boot: {since: number|null}|null = !inTelegram && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && firstLoadOfVisit() ? { since: null } : null;

/** The machine the town is shown on: `styleId` is its name in the preferences. */
const machine = () => machineOf(state.styleId);
const renderer = new Renderer(canvas, machine());
const sound = new Sound();
/** whom the town is watched through, and from where (ui/camera.ts) */
const camera = new Camera();

/**
 * A browser lets a page sound only after a click or a key press: on the first one (and after the
 * browser has put the audio to sleep) the sound the person asked for is switched on.
 * (For a finger it is lifting it that counts as the press, so that is what is listened for.)
 */
function wakeSound() {
  if (state.sound && !sound.on) sound.turn(true);
  sound.nudge();
}
window.addEventListener('pointerup', wakeSound, true);
window.addEventListener('keydown', wakeSound, true);

/**
 * A place of the town that answers to a click: its rectangle in world coordinates, what the picture
 * says of it while the pointer is over it, and what a click on it asks for.
 */
type Place = {area: Box, label: string, action: Action};

/**
 * Places of the town that answer to a click. The server room keeps the records of the day:
 * clicking it opens the day's totals.
 */
const PLACES: Place[] = [
  { area: roomBox(roomNamed('server')), label: 'ИТОГИ ДНЯ', action: { type: 'stats' } },
];

const TIME_MODES: Array<HudModel['timeMode']> = ['auto', 'day', 'dusk', 'night', 'dawn'];
const TIME_HOURS = { day: 13, dusk: 19, night: 23.5, dawn: 6.2 };

/** Where the facts of the town come from: a server (this computer's, or the relay), or the demo. */
let source: StreamSource|DemoSource;
let director: Director;

/** A director for the source in use: it is told how the town's clock stands (the clock of its city, where that is known). */
const newDirector = () => new Director(state.demo ? TIERS.demo : TIERS.live, {
  clockAt: moment => townClock(weatherReport(), moment, new Date(moment)),
});

function openSource() {
  if (source) source.close();
  if (state.demo) source = new DemoSource(Date.now());
  else if (inTelegram) source = new StreamSource('/api/tg/events', { authorization: `tma ${signIn}` });
  else source = new StreamSource('/api/events');
  director = newDirector();
  camera.reset();
  // (a source that has its facts at hand is staged at once, not at the next tick)
  think();
}

const everyone = () => [...director.actors.values(), ...director.bots.values()];
/** @param id of an agent or of a helper */
const findActor = (id: string|null) => (id === null ? null : director.actors.get(id) || director.bots.get(id) || null);
const nameOf = (actor: {name: string}) => actor.name;

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

/**
 * One game pixel covers a whole number of physical screen pixels, so the picture stays crisp
 * on any display density. The automatic scale keeps the whole height of the town and a usable
 * width in view; the user's zoom steps are added on top of it.
 */
function fit() {
  const density = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(window.innerWidth * density));
  const h = Math.max(1, Math.round(window.innerHeight * density));
  // on a phone everything must be big enough to read and to tap, so a narrower view is accepted
  const widthFor = (scale: number) => (scale > 2 && !touch ? LAYOUT.comfortViewW : LAYOUT.minViewW);
  let auto = Math.max(1, Math.floor(h / LAYOUT.minViewH));
  while (auto > 1 && w / auto < widthFor(auto)) auto--;
  const scale = Math.min(12, Math.max(1, auto + state.zoom));
  state.zoom = scale - auto;
  state.scale = scale;
  state.pixel = scale / density;
  const viewW = Math.ceil(w / scale);
  const viewH = Math.ceil(h / scale);
  renderer.resize(viewW, viewH);
  canvas.style.width = `${viewW * state.pixel}px`;
  canvas.style.height = `${viewH * state.pixel}px`;
  document.documentElement.style.setProperty('--px', `${state.pixel}px`);
  applyStyle();
}

function applyStyle() {
  renderer.setMachine(machine());
  sound.setChip(machine().sound);
  // (the forms over the game are dressed for the machine as well: forms.css)
  document.body.dataset.machine = machine().id;
  // scan lines need at least two screen pixels per game pixel
  document.body.classList.toggle('crt', state.crt && state.scale >= 2);
}

// ---------------------------------------------------------------------------------------------
// Actions and input
// ---------------------------------------------------------------------------------------------

/** The agents of the town in the order of their places. */
const cast = () => [...director.actors.values()].sort((a, b) => a.slot - b.slot);
/** @param dx how far, in game pixels */
const pan = (dx: number) => camera.panTo(camera.x + dx, canvas.width);

/**
 * Switches to another machine: its picture, its interface and its sound chip, which says hello.
 * @param id the name of the machine (gfx/machines.ts)
 */
function useMachine(id: string) {
  state.styleId = id;
  applyStyle();
  savePrefs();
  sound.play('boot');
}

/** @param action what a click or a key asks for */
function perform(action: Action) {
  sound.play('click');
  switch (action.type) {
    case 'style': {
      const ids = Object.keys(MACHINES);
      useMachine(ids[(ids.indexOf(machine().id) + 1) % ids.length]);
      break;
    }
    case 'sound':
      state.sound = sound.turn(!state.sound);
      savePrefs();
      sound.play('boot');
      break;
    case 'crt':
      state.crt = !state.crt;
      applyStyle();
      savePrefs();
      break;
    case 'time':
      state.timeMode = TIME_MODES[(TIME_MODES.indexOf(state.timeMode) + 1) % TIME_MODES.length];
      break;
    case 'camera':
      camera.toggleAuto();
      break;
    case 'demo':
      state.demo = !state.demo;
      openSource();
      break;
    case 'help':
      hud.helpOpen = !hud.helpOpen;
      hud.statsOpen = false;
      break;
    case 'stats':
      hud.statsOpen = !hud.statsOpen;
      hud.helpOpen = false;
      break;
    case 'sheet':
      sheet.open();
      break;
    case 'select':
      camera.select(action.id);
      break;
    case 'zoom':
      state.zoom += action.step;
      fit();
      savePrefs();
      break;
    default:
      break;
  }
}

/** @param event where the pointer is, in the window @returns the same in game pixels */
const toGame = (event: {clientX: number, clientY: number}): {x: number, y: number} => {
  const box = canvas.getBoundingClientRect();
  return { x: (event.clientX - box.left) / state.pixel, y: (event.clientY - box.top) / state.pixel };
};

/** How far outside a target a tap still counts, in game pixels. */
const slop = touch ? 4 : 1;

/** @param point of the screen, in game pixels @returns the id of the actor drawn there */
function actorAt(point: {x: number, y: number}): string|null {
  for (let i = state.hits.length - 1; i >= 0; i--) {
    const hit = state.hits[i];
    if (point.x >= hit.x - slop && point.x < hit.x + hit.w + slop && point.y >= hit.y - slop - 1 && point.y < hit.y + hit.h + slop - 1) return hit.id;
  }
  return null;
}

/** The clickable place of the town under a point of the screen, if any. @param point */
function placeAt(point: {x: number, y: number}) {
  const x = point.x + Math.round(camera.x);
  const y = point.y - (canvas.height - LAYOUT.panelH - LAYOUT.streetH);
  return PLACES.find(({ area }) => x >= area.x && x < area.x + area.w && y >= area.y && y < area.y + area.h) || null;
}

/**
 * The press that is on the picture now: where it began, where the camera stood then, and whether it
 * has moved far enough to be a drag of the town and not a click.
 */
let drag: {startX: number, camX: number, moved: boolean}|null = null;

canvas.addEventListener('pointerdown', event => {
  canvas.setPointerCapture(event.pointerId);
  drag = { startX: event.clientX, camX: camera.x, moved: false };
});

canvas.addEventListener('pointermove', event => {
  if (drag) {
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 4) drag.moved = true;
    if (drag.moved) camera.panTo(drag.camX - dx / state.pixel, canvas.width);
    state.pointer = null;
    return;
  }
  // (only a pointer that hovers has something under it: a finger is either down or gone)
  state.pointer = event.pointerType === 'touch' ? null : toGame(event);
});

canvas.addEventListener('pointerleave', () => {
  state.pointer = null;
});

/** What the pointer is over right now: the town moves under it also when it does not move itself. */
function lookUnderPointer() {
  const point = state.pointer;
  const overHud = point ? Boolean(hud.hit(point.x, point.y, slop)) : false;
  state.hoverId = point && !overHud ? actorAt(point) : null;
  state.hoverPlace = point && !overHud && !state.hoverId ? placeAt(point) : null;
  const cursor = state.hoverId || state.hoverPlace || overHud ? 'pointer' : 'grab';
  if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
}

canvas.addEventListener('pointerup', event => {
  const wasDrag = drag && drag.moved;
  drag = null;
  // (a press while the machine is being switched on gets on with it, and does nothing else)
  if (boot) {
    boot = null;
    return;
  }
  if (wasDrag) return;
  const point = toGame(event);
  const action = hud.hit(point.x, point.y, slop);
  if (action) {
    perform(action);
    return;
  }
  const id = actorAt(point);
  if (id) {
    camera.select(id);
    return;
  }
  const place = placeAt(point);
  if (place) perform(place.action);
});

canvas.addEventListener('pointercancel', () => {
  drag = null;
  state.pointer = null;
});

canvas.addEventListener('wheel', event => {
  event.preventDefault();
  pan((Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) / state.pixel);
}, { passive: false });

/** Keys are matched by position on the keyboard, so they work in any layout (Russian included). */
const KEYS: Record<string, (event: KeyboardEvent) => void> = {
  Digit1: () => useMachine('sega'),
  Digit2: () => useMachine('dendy'),
  KeyS: () => perform({ type: 'sound' }),
  KeyC: () => perform({ type: 'crt' }),
  KeyD: () => perform({ type: 'demo' }),
  KeyT: () => perform({ type: 'time' }),
  KeyA: () => camera.release(true),
  KeyH: () => perform({ type: 'help' }),
  KeyI: () => perform({ type: 'stats' }),
  KeyP: () => perform({ type: 'sheet' }),
  Slash: () => perform({ type: 'help' }),
  F1: () => perform({ type: 'help' }),
  Escape: () => {
    if (hud.helpOpen || hud.statsOpen) {
      hud.helpOpen = false;
      hud.statsOpen = false;
    } else {
      camera.release();
    }
  },
  ArrowLeft: () => pan(-24),
  ArrowRight: () => pan(24),
  Equal: () => perform({ type: 'zoom', step: 1 }),
  NumpadAdd: () => perform({ type: 'zoom', step: 1 }),
  Minus: () => perform({ type: 'zoom', step: -1 }),
  NumpadSubtract: () => perform({ type: 'zoom', step: -1 }),
  Tab: event => {
    const agents = cast();
    if (!agents.length) return;
    const index = agents.findIndex(actor => actor.id === camera.selectedId);
    camera.select(agents[(index + (event.shiftKey ? agents.length - 1 : 1)) % agents.length].id);
  },
};

window.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // the sheet is a form: keys belong to it, but for the one that shuts it
  if (sheet.isOpen) {
    if (event.code === 'Escape') sheet.close();
    return;
  }
  // (a key while the machine is being switched on gets on with it, and does nothing else)
  if (boot) {
    boot = null;
    event.preventDefault();
    return;
  }
  const handler = KEYS[event.code];
  if (!handler) return;
  event.preventDefault();
  handler(event);
});

window.addEventListener('resize', fit);

// ---------------------------------------------------------------------------------------------
// Text mirror of the scene for screen readers (and for anything that cannot look at a canvas)
// ---------------------------------------------------------------------------------------------

let rosterText = '';
let waitingBefore = 0;
/** in Telegram, the "connect a computer" sheet opens by itself once, for somebody who has no computer connected yet */
let pairingOffered = false;

/**
 * The weather the server reports for the town's city (server/weather.ts); null when it reports
 * none, or none that is still the weather now.
 */
const weatherReport = () => freshReport(source.meta.weather, source.now());

/** The name of the city the town stands in, where the server tells it; null where it does not. */
const townPlace = () => (typeof source.meta.place === 'string' && source.meta.place ? source.meta.place : null);

/** The air of the town at this moment: the weather of its city, when that is known, and the season. */
const airNow = () => airOf(weatherReport(), new Date());

function everySecond() {
  // whoever cannot see the picture is told the scene in words
  const lines = sceneLines({ actors: everyone(), air: airNow(), place: townPlace(), limit: director.limit });
  const text = lines.join('\n');
  if (text !== rosterText) {
    rosterText = text;
    roster.replaceChildren(...lines.map(line => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
  }

  const waiting = [...director.actors.values()].filter(actor => actor.intent.mode === 'attention').length;
  document.title = waiting ? `(${waiting}) ждут вас — Агентоград` : 'Агентоград';
  if (inTelegram && waiting > waitingBefore) buzz();
  waitingBefore = waiting;

  if (pairing && !state.demo && source.connected) {
    pairing.update(source.meta);
    // (what the relay says of the person's computer: one it has never heard from is offered to be connected)
    const computer = source.meta.collector;
    if (!pairingOffered && computer && !computer.seenAt) pairing.open();
    pairingOffered = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------------------------

let lastFrame = performance.now();
const started = performance.now();

/** A console draws 60 pictures a second; fast displays would only repeat the same one. */
const FRAME_MS = 1000 / 60;
/** How often the facts are read and the cast is directed. */
const THINK_MS = 200;
/** How long the first picture waits for the source to answer: a town nothing is known of yet is not painted. */
const FIRST_ANSWER_MS = 500;

const playCues = () => {
  for (const cue of director.takeCues()) sound.play(cue.name, cue.x);
};

/**
 * Reads what the agents are doing and directs the cast. On a timer of its own, not with the
 * pictures: a browser draws nothing for a tab that is not looked at, and that is when an agent
 * that begins to wait for the person has to be heard, and counted in the title of the tab.
 */
function think() {
  // fact sheets are stamped with their source's clock
  const now = source.now();
  const facts = source.read(now);
  // The weather first: where the cast is sent depends on it. Until the source has answered nothing
  // is known of the weather, and nothing is said of it: the director is told once there is something to tell.
  if (source.connected !== null) director.setAir(airNow());
  if (facts) director.cast(facts, now); // until the source has data there is nothing to stage
  camera.pick(cast(), findActor(camera.selectedId), now);
  playCues();
}

/** @param nowPerf when this picture begins, by the clock of the pictures (milliseconds) */
function frame(nowPerf: number) {
  requestAnimationFrame(frame);
  if (nowPerf - lastFrame < FRAME_MS - 1) return;
  const elapsed = (nowPerf - lastFrame) / 1000;
  lastFrame = nowPerf;
  if (boot) {
    if (boot.since === null) {
      boot.since = nowPerf;
      sound.play('boot');
    }
    const switchedOn = bootOf(machine());
    const sinceThen = (nowPerf - boot.since) / 1000;
    if (sinceThen < switchedOn.seconds) {
      renderer.show((ctx, width, height) => switchedOn.paint(ctx, width, height, sinceThen));
      return;
    }
    boot = null;
  }
  // a frame's timestamp is the start of the frame and can precede the moment this script started
  const time = Math.max(0, (nowPerf - started) / 1000);
  if (source.connected === null && time * 1000 < FIRST_ANSWER_MS) return;
  // After a long pause (a hidden tab) nobody has moved though the cast was directed all the while:
  // the scene is set up afresh instead of everybody sprinting to where they should be by now.
  if (elapsed > 3) {
    director = newDirector();
    think();
  }
  const dt = Math.min(0.1, Math.max(0, elapsed));
  // the wall clock follows this device
  const now = source.now();
  const date = new Date();
  const air = airNow();

  director.update(dt);
  camera.move(dt, findActor(camera.selectedId), canvas.width);
  sound.listenFrom(camera.x, canvas.width);
  playCues();
  lookUnderPointer();

  // the sky follows the sun of the town's city where the server knows it, and this device's clock otherwise
  const hour = state.timeMode === 'auto' ? skyHour(weatherReport(), now, date.getHours() + date.getMinutes() / 60) : TIME_HOURS[state.timeMode];
  // the clocks of the town (the one in the corner, the one on the wall) show the time of its city
  const clock = townClock(weatherReport(), now, date);
  const model: HudModel = {
    time,
    clock,
    // the name of the city stands beside its own clock, never beside the clock of this device
    place: clock.ofCity ? townPlace() : null,
    machine: machine(),
    sound: state.sound,
    crt: state.crt,
    demo: state.demo,
    timeMode: state.timeMode,
    air,
    /** the limit of the account that holds the town up, if one does (Director.limit) */
    limit: director.limit,
    weatherHelp: weatherHelp({ demo: state.demo, inTelegram, known: Boolean(weatherReport()), place: townPlace() }),
    /** fingers, not keys: the help says what a touch does */
    touch,
    autoCamera: camera.auto,
    connected: source.connected,
    /** in Telegram: whether the person's computer is reporting (null while unknown) */
    computer: inTelegram && !state.demo && source.connected && source.meta.collector ? source.meta.collector.online : null,
    /** the button of the sheet: in Telegram the person's computer, for whoever is signed in; on the computer itself, its settings */
    sheetButton: inTelegram ? (signIn ? 'computer' : null) : 'settings',
    notice: townNotice({ demo: state.demo, inTelegram, residents: director.actors.size, source }),
    agents: cast(),
    selected: findActor(camera.selectedId),
    nameOf,
    /** the clock the fact sheets are stamped with */
    now,
    /** the totals of the day, worked out only while their window is open */
    day: hud.statsOpen ? summarizeDay(source.meta.day || null, sessionsAtWork([...director.actors.values()].flatMap(actor => [actor.fact, ...actor.helpers]), now, director.tiers)) : null,
    nameOfSession: id => {
      const actor = director.actors.get(id);
      return actor ? actor.name : '';
    },
  };
  state.hits = renderer.draw({
    camX: camera.x,
    time,
    clock,
    hour,
    director,
    air,
    selectedId: camera.selectedId,
    hoverId: state.hoverId,
    highlight: state.hoverPlace,
    nameOf,
    drawHud: (ctx, width, height) => hud.draw(ctx, width, height, model),
  });
}

openSource();
fit();
setInterval(think, THINK_MS);
setInterval(everySecond, 1000);
requestAnimationFrame(frame);
