/**
 * The interface drawn over the town: buttons along the top with the town's clock beside them, the
 * word about the weather at the roadside, the status panel at the bottom, the help window.
 * Everything it draws that can be clicked is recorded as a region with an action.
 */

import { LAYOUT } from '../config.ts';
import { c3 } from '../gfx/palette.ts';
import { rect } from '../gfx/pixels.ts';
import { drawText, textWidth, fitText, wrapText } from '../gfx/font.ts';
import { drawIcon } from '../gfx/bubble.ts';
import { characterFor, botFor } from '../gfx/characters.ts';
import { statusLine, placeLine, duration, modelName, entrypointName, turnScore, kindName, skyWord, limitNote } from './text.ts';
import { clockLine, PART_GAP } from './clockline.ts';
import { shortDate } from '../sim/daybook.ts';
import { SKINS } from './skins.ts';
import type { Machine } from '../gfx/machines.ts';
import type { Air } from '../sim/weather.ts';
import type { Actor } from '../sim/actor.ts';
import type { TownLimit } from '../sim/director.ts';
import type { DaySummary } from '../sim/daybook.ts';
import type { Box } from '../world/map.ts';
import type { Skin } from './skins.ts';

/** What a click on a part of the interface asks for: main.ts `perform` does it. */
export type Action = {type: 'style'|'sound'|'crt'|'time'|'camera'|'demo'|'help'|'stats'|'sheet'} | {type: 'select', id: string} | {type: 'zoom', step: number};

/** What the interface shows: put together in main.ts, in the frame loop. */
export interface HudModel {
  /** seconds since start (animation clock) */
  time: number;
  /** what the clocks of the town show (sim/weather.ts townClock) */
  clock: {weekday: number, hour: number, minute: number};
  /** the name of the town's city, when it stands beside the clock */
  place: string|null;
  machine: Machine;
  /** the person wants sound */
  sound: boolean;
  crt: boolean;
  demo: boolean;
  /** which time of the day the sky is held at; 'auto': at none */
  timeMode: keyof typeof TIME_LABELS;
  air: Air;
  /** the limit of the account that holds the town up, if one does (Director.limit) */
  limit: TownLimit|null;
  /** the lines of the help window about the weather (ui/notices.ts weatherHelp) */
  weatherHelp: string[];
  /** fingers, not keys: the help says what a touch does */
  touch: boolean;
  autoCamera: boolean;
  /** whether the facts are coming (null: the source has not answered yet) */
  connected: boolean|null;
  /** in Telegram: whether the person's computer is reporting (null while unknown) */
  computer: boolean|null;
  /**
   * the button of the page's sheet: in Telegram the person's
   * computer, for whoever is signed in; on the computer itself, its settings
   */
  sheetButton: 'computer'|'settings'|null;
  /**
   * the lines of the window in the middle of the town, the first one its
   * heading (ui/notices.ts townNotice); null when there is nothing to say
   */
  notice: string[]|null;
  /** the agents of the town, in the order of their places */
  agents: Actor<'agent'>[];
  /** whoever the camera watches: an agent or a helper */
  selected: Actor|null;
  /** what an actor is called */
  nameOf: (actor: Actor) => string;
  /** the clock the fact sheets are stamped with */
  now: number;
  /** the totals of the day (sim/daybook.ts), worked out only while their window is open */
  day: DaySummary|null;
  /** what the agent of a session is called; '' when it is not in town */
  nameOfSession: (id: string) => string;
}

/** Where the texts at the top stand: the left edge, the row of the buttons, and how far apart the rows under it are. */
const LEFT = 4;
const FIRST_ROW = 5;
const ROW_STEP = 12;
const SECOND_ROW = FIRST_ROW + ROW_STEP;
/** The colour of the line about a limit of the account, and how much room the hourglass before it takes. */
const LIMIT_COLOR = c3('752');
const LIMIT_ICON_W = 14;
/** How far under the pavement the word about the weather stands: on the roadway, between the kerb and the marks. */
const ROAD_LINE = 8;

/** The colours of the line that says where and when the town is (ui/clockline.ts). */
const LINE_COLORS = { clock: c3('777'), place: c3('667') };
/** Degrees are shown in the colour of what they feel like: frost, a mild day, heat. @param tempC */
const warmthColor = (tempC: number) => (tempC < 0 ? c3('477') : tempC >= 25 ? c3('752') : c3('774'));

/** Colours of the kinds of work in the day's totals (asked by whatever name a report has for a kind: one this table does not know is "the rest"). */
const KIND_COLORS: Record<string, string|undefined> & {other: string} = {
  code: c3('774'), research: c3('577'), terminal: c3('362'), web: c3('247'), delegate: c3('750'),
  plan: c3('735'), ask: c3('722'), integration: c3('667'), report: c3('574'), other: c3('445'),
};

/** Columns of the table of the day's totals, from the right edge leftwards; narrow windows drop the last ones. */
const DAY_COLUMNS: Array<{head: string, w: number, value: (row: DaySummary['rows'][number]) => string}> = [
  { head: 'В РАБОТЕ', w: 66, value: row => duration(row.workMs) },
  { head: 'ДЕЙСТВ', w: 42, value: row => String(row.calls) },
  { head: 'ХОДЫ', w: 32, value: row => String(row.turns) },
  { head: 'ФАЙЛЫ', w: 38, value: row => String(row.files) },
  { head: 'ОШИБ', w: 34, value: row => String(row.failed) },
];
const DAY_ROWS = 6;

const LEGEND = [
  ['code', 'ПИШЕТ КОД'], ['search', 'ЧИТАЕТ, ИЩЕТ'], ['term', 'КОМАНДЫ'], ['web', 'ИНТЕРНЕТ'],
  ['plan', 'ПЛАН'], ['bot', 'ПОМОЩНИКИ'], ['think', 'ДУМАЕТ'], ['ask', 'ЖДЁТ ВАС!'],
  ['check', 'ГОТОВО'], ['cup', 'ПЕРЕРЫВ'], ['note', 'СВОИ ДЕЛА'], ['home', 'ДОМА'],
  ['zzz', 'СПИТ'], ['warn', 'ОШИБКА'], ['wait', 'ЖДЁТ ЛИМИТ'],
];

const TIME_LABELS = { auto: 'ЧАС:АВТО', day: 'ДЕНЬ', dusk: 'ЗАКАТ', night: 'НОЧЬ', dawn: 'УТРО' };

/** How the help window begins: what the town is. (Two paragraphs; a wide window shows them as three lines.) */
const HELP_INTRO = [
  'КАЖДЫЙ ЖИТЕЛЬ — СЕССИЯ CLAUDE CODE НА ЭТОМ ПК.',
  'ИДЁТ ХОД — АГЕНТ В ОФИСЕ. ХОД ОКОНЧЕН — КОФЕ, ПОТОМ ГОРОД, ДОМ И СОН. РОБОТЫ — ЕГО СУБАГЕНТЫ.',
];

/** What the key of the page's sheet is said to open: by the kind of its button (see drawTop). */
const SHEET_KEY = { settings: ' · P НАСТРОЙКИ', computer: ' · P ПК' };

/** The last lines of the help window: what the keys do, or, where there are fingers and no keys, what a touch does. */
const keyNotes = (sheetButton: HudModel['sheetButton']) => [
  '1/2 ПРИСТАВКА · S ЗВУК · C ЭКРАН · D ДЕМО',
  `T ВРЕМЯ СУТОК · A АВТОКАМЕРА${sheetButton ? SHEET_KEY[sheetButton] : ''}`,
  'I ИТОГИ ДНЯ (ИЛИ ЩЕЛЧОК ПО СЕРВЕРНОЙ)',
  'TAB СЛЕДУЮЩИЙ · ←→ ОБЗОР · +/- МАСШТАБ',
];
const TOUCH_NOTES = [
  'КОСНИТЕСЬ АГЕНТА — СЛЕДИТЬ ЗА НИМ',
  'СЕРВЕРНОЙ — ИТОГИ ДНЯ',
  'ВЕДИТЕ ПАЛЬЦЕМ — ОСМОТРЕТЬСЯ',
];

export class Hud {
  declare regions: Array<Box & {action: Action}>;
  declare helpOpen: boolean;
  declare statsOpen: boolean;
  declare typing: { key: string; since: number; };

  constructor() {
    /** what of the latest picture can be clicked, in screen pixels, and what a click on it asks for */
    this.regions = [];
    this.helpOpen = false;
    /** the window with the totals of the day */
    this.statsOpen = false;
    this.typing = { key: '', since: 0 };
  }

  /**
   * @param slop how far outside a region a tap still counts (fingers are less exact than a mouse)
   * @returns the action under the point, if any
   */
  hit(x: number, y: number, slop: number = 0): Action|null {
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i];
      if (x >= r.x - slop && x < r.x + r.w + slop && y >= r.y - slop && y < r.y + r.h + slop) return r.action;
    }
    return null;
  }

  /**
   * @param width of the screen, in game pixels
   * @param model what to show: put together in main.ts, in the frame loop
   */
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, model: HudModel) {
    this.regions = [];
    /** how the machine in use draws the parts of the interface */
    const skin = SKINS[model.machine.skin];
    this.drawWeather(ctx, height, model);
    this.drawTop(ctx, skin, width, model);
    this.drawPanel(ctx, skin, width, height, model);
    const windowOpen = this.helpOpen || this.statsOpen;
    if (model.notice && !windowOpen) this.drawNotice(ctx, skin, width, height, model.notice);
    if (this.statsOpen) this.drawStats(ctx, skin, width, height, model);
    if (this.helpOpen) this.drawHelp(ctx, skin, width, height, model);
  }

  /** @param skin how the machine in use draws the parts of the interface (the same for every part below) */
  drawTop(ctx: CanvasRenderingContext2D, skin: Skin, width: number, model: HudModel) {
    // Laid out from the right edge; on a narrow screen the leftmost ones are left out (their keys
    // still work). So the order is the priority: what a phone, which has no keys, must keep goes right.
    const buttons: Array<{label: string, action: Action, lit: boolean, alarm?: boolean}> = [
      { label: 'КАМЕРА', action: { type: 'camera' }, lit: model.autoCamera },
      { label: 'CRT', action: { type: 'crt' }, lit: model.crt },
      { label: TIME_LABELS[model.timeMode], action: { type: 'time' }, lit: model.timeMode !== 'auto' },
      { label: model.machine.label, action: { type: 'style' }, lit: false },
      { label: 'ЗВУК', action: { type: 'sound' }, lit: model.sound },
      { label: 'ИТОГИ', action: { type: 'stats' }, lit: this.statsOpen },
      { label: 'ДЕМО', action: { type: 'demo' }, lit: model.demo },
    ];
    // The button of the page's sheet. In Telegram it is the person's computer («ПК»): lit while the
    // computer reports, flashing red while it does not. In the town of the computer itself it is the
    // settings: a cog-wheel.
    if (model.sheetButton === 'computer') {
      const silent = model.computer === false && Math.floor(model.time * 2) % 2 === 0;
      buttons.push({ label: 'ПК', action: { type: 'sheet' }, lit: model.computer === true, alarm: silent });
    } else if (model.sheetButton === 'settings') {
      buttons.push({ label: '⚙', action: { type: 'sheet' }, lit: false });
    }
    buttons.push({ label: '?', action: { type: 'help' }, lit: this.helpOpen });

    let x = width - 3;
    for (let i = buttons.length - 1; i >= 0; i--) {
      const button = buttons[i];
      const w = textWidth(button.label) + 7;
      if (x - w < 2) break;
      x -= w;
      skin.button(ctx, x, 3, w, 11, button.label, button.alarm ? 'alarm' : button.lit ? 'lit' : 'idle');
      this.regions.push({ x, y: 3, w, h: 11, action: button.action });
      x -= 2;
    }

    // Where and when the town is: its clock, its city and the degrees outdoors there. Beside the
    // buttons when there is room (with the name of the town before it when there is more), otherwise
    // in a row of its own under them; then the state of the data source, if that fits too.
    const note = model.demo ? 'ДЕМО' : model.connected === false ? 'НЕТ СВЯЗИ' : '';
    const line = clockLine({ clock: model.clock, place: model.place, tempC: model.air.tempC, note }, x - LEFT - PART_GAP, width - 2 * LEFT);
    const top = line.own ? SECOND_ROW : FIRST_ROW;
    const end = line.own ? width - LEFT : x;
    let left = LEFT;
    if (line.title) left += skin.title(ctx, line.title, left, top) + PART_GAP + 2;
    for (const part of line.parts) {
      const color = part.kind === 'temp' ? warmthColor(part.tempC) : LINE_COLORS[part.kind];
      left += drawText(ctx, part.text, left, top, color, { outline: c3('001') }) + PART_GAP;
    }
    if (note && left + textWidth(note) + PART_GAP <= end && Math.floor(model.time * 2) % 2) {
      drawText(ctx, note, left, top, model.demo ? c3('277') : c3('722'), { outline: c3('001') });
    }
    if (model.limit) this.drawLimit(ctx, skin, width, top + ROW_STEP, model.limit);
  }

  /**
   * The limit of the account that holds the town up, in a row of its own under the clock: which one,
   * until when, and how long is left, in the fullest wording the row has room for.
   * @param limit Director.limit
   */
  drawLimit(ctx: CanvasRenderingContext2D, skin: Skin, width: number, top: number, limit: TownLimit) {
    const room = width - 2 * LEFT - LIMIT_ICON_W;
    const wordings = limitNote(limit, limit.until);
    // (there is always a wording: the shortest is the last)
    const text = wordings.find(wording => textWidth(wording) <= room) || wordings[wordings.length - 1];
    skin.tile(ctx, LEFT, top - 2, 11, 11, c3('777'));
    drawIcon(ctx, 'wait', LEFT + 2, top, 0);
    drawText(ctx, fitText(text, room), LEFT + LIMIT_ICON_W, top, LIMIT_COLOR, { outline: c3('001') });
  }

  /**
   * What the sky does, in a word, at the roadside in the corner. It is told, not chosen: the town
   * has the weather of its city. Where that is not known there is nothing to tell.
   */
  drawWeather(ctx: CanvasRenderingContext2D, height: number, model: HudModel) {
    if (model.air.from !== 'report') return;
    const street = height - LAYOUT.panelH - LAYOUT.streetH;
    drawText(ctx, skyWord(model.air), LEFT, street + ROAD_LINE, c3('777'), { outline: c3('001') });
  }

  /** @param ctx @param skin @param width @param height @param model */
  drawPanel(ctx: CanvasRenderingContext2D, skin: Skin, width: number, height: number, model: HudModel) {
    const y = height - LAYOUT.panelH;
    const { machine } = model;
    skin.panel(ctx, y, width, LAYOUT.panelH);

    // roster: one badge per agent, on the right, as many as fit beside the text
    const cell = 15;
    const listed = model.agents.slice(0, Math.max(0, Math.floor((width - 150) / cell)));
    const rosterW = listed.length * cell + 2;
    let rx = width - rosterW;
    for (const actor of listed) {
      const selected = actor === model.selected;
      const urgent = actor.intent.mode === 'attention' && Math.floor(model.time * 3) % 2;
      rect(ctx, rx, y + 6, 14, 37, selected ? c3('774') : c3('235'));
      rect(ctx, rx + 1, y + 7, 12, 35, urgent ? c3('722') : selected ? c3('125') : c3('013'));
      ctx.drawImage(characterFor(actor.id, machine).portrait.canvas, 2, 0, 12, 14, rx + 1, y + 8, 12, 14);
      skin.tile(ctx, rx + 2, y + 27, 10, 11, c3('777'));
      drawIcon(ctx, actor.intent.icon, rx + 4, y + 29, model.time);
      this.regions.push({ x: rx, y: y + 6, w: 14, h: 37, action: { type: 'select', id: actor.id } });
      rx += cell;
    }

    const textLeft = 46;
    const textW = width - rosterW - textLeft - 6;
    const actor = model.selected;
    if (!actor) {
      const working = model.agents.filter(a => a.intent.mode === 'work').length;
      const waiting = model.agents.filter(a => a.intent.mode === 'attention').length;
      skin.title(ctx, 'АГЕНТОГРАД', 6, y + 6);
      drawText(ctx, fitText(`В ГОРОДЕ: ${model.agents.length} · РАБОТАЮТ: ${working} · ЖДУТ ВАС: ${waiting}`, width - rosterW - 12), 6, y + 16, c3('777'));
      drawText(ctx, fitText('НАЖМИТЕ НА АГЕНТА, ЧТОБЫ СЛЕДИТЬ ЗА НИМ', width - rosterW - 12), 6, y + 26, c3('467'));
      return;
    }

    const fact = actor.fact;
    skin.frame(ctx, 4, y + 6, 38, 38, c3('124'));
    const name = model.nameOf(actor);
    let about;
    if (actor.kind === 'agent') {
      ctx.drawImage(characterFor(actor.id, machine).portrait.canvas, 7, y + 8, 32, 34);
      const branch = fact.branch && fact.branch !== 'HEAD' ? ` (${fact.branch})` : '';
      about = `${fact.project || 'БЕЗ ПРОЕКТА'}${branch}`;
    } else {
      const sprite = botFor(actor.parent ? characterFor(actor.parent.id, machine).look.shirt : [c3('750'), c3('774')], machine).idle1;
      ctx.drawImage(sprite.canvas, 11, y + 11, 24, 28);
      about = actor.parent ? `ПОМОЩНИК АГЕНТА ${model.nameOf(actor.parent)}` : 'ПОМОЩНИК';
      if (fact.agentType) about += ` · ${fact.agentType}`;
    }

    // line 1: who; the model goes to the right edge when there is room
    const nameW = drawText(ctx, name, textLeft, y + 6, c3('774'));
    const badge = [modelName(fact.model), entrypointName(fact.entrypoint)].filter(Boolean).join(' · ');
    const badgeW = textWidth(badge);
    const aboutW = textW - nameW - 8 - (badgeW + 8 < textW / 2 ? badgeW + 8 : 0);
    drawText(ctx, fitText(about, aboutW), textLeft + nameW + 8, y + 6, c3('467'));
    if (badgeW + 8 < textW / 2) drawText(ctx, badge, textLeft + textW, y + 6, c3('445'), { align: 'right' });

    // line 2: what it is doing, typed out when it changes
    const status = statusLine(fact, actor.intent);
    const key = `${actor.id}|${status}`;
    if (key !== this.typing.key) this.typing = { key, since: model.time };
    const fitted = fitText(status, textW - 8);
    const typed = [...fitted].slice(0, Math.floor((model.time - this.typing.since) * 60)).join('');
    drawText(ctx, '►', textLeft, y + 16, actor.intent.mode === 'attention' ? c3('722') : c3('362'));
    drawText(ctx, typed, textLeft + 7, y + 16, c3('777'));

    // line 3: where the body is, and for how long nothing has happened
    const place = `${placeLine(actor)} · ${duration(actor.intent.idleMs)} НАЗАД`;
    drawText(ctx, fitText(place, textW), textLeft, y + 26, c3('277'));

    // line 4: the score of the turn while it is fresh, otherwise the title of the session
    const { mode } = actor.intent;
    const fresh = ['work', 'attention', 'supervise', 'break'].includes(mode);
    // (a turn that runs has run until now; one that is over, until it ended: until the last entry of
    // the session, where an earlier version's sheet does not say when that was)
    const until = mode === 'work' || mode === 'attention' ? model.now : fact.endedAt || fact.lastEventAt;
    const scores = fresh && actor.kind === 'agent' ? turnScore(fact, until) : [];
    // the fullest wording the panel has room for: a narrow one keeps the counts and drops the labels around them
    const score = scores.find(wording => textWidth(wording) <= textW) || scores.at(-1);
    if (score) drawText(ctx, fitText(score, textW), textLeft, y + 36, c3('574'));
    else if (fact.title) drawText(ctx, fitText(fact.title, textW), textLeft, y + 36, c3('445'));
  }

  /**
   * The totals of the day: all sessions together, what kinds of work it was, and the busiest sessions.
   * `model.day` is the summary of sim/daybook.ts, or null when the server has sent no report.
   */
  drawStats(ctx: CanvasRenderingContext2D, skin: Skin, width: number, height: number, model: HudModel) {
    const w = Math.min(width - 8, 300);
    const h = 160;
    const x = Math.round((width - w) / 2);
    const y = Math.max(16, Math.round((height - LAYOUT.panelH - h) / 2));
    skin.frame(ctx, x, y, w, h);
    this.regions.push({ x: 0, y: 0, w: width, h: height, action: { type: 'stats' } });

    const left = x + 7;
    const inner = w - 14;
    const line = (text: string, row: number, color: string = c3('667')) => drawText(ctx, fitText(text, inner), left, y + 7 + row * 10, color);
    const day = model.day;
    line(day ? `ИТОГИ ДНЯ · ${shortDate(day.date)}` : 'ИТОГИ ДНЯ', 0, c3('774'));
    if (!day || !day.rows.length) {
      // no report is not a day without work: the first says nothing about the second
      line(day ? 'СЕГОДНЯ АГЕНТЫ ЕЩЁ НЕ РАБОТАЛИ' : 'ОТЧЁТ О ДНЕ ЕЩЁ НЕ ПОЛУЧЕН', 2);
      line('ЛЮБОЙ ЩЕЛЧОК ЗАКРЫВАЕТ ЭТО ОКНО', 13, c3('445'));
      return;
    }

    const { total, rows } = day;
    line(`ХОДОВ: ${total.turns} · ДЕЙСТВИЙ: ${total.calls} · ФАЙЛОВ: ${total.files} · ОШИБОК: ${total.failed}`, 1, c3('777'));
    line(`В РАБОТЕ: ${duration(total.workMs)}${total.helperCalls ? ` · ДЕЙСТВИЙ ПОМОЩНИКОВ: ${total.helperCalls}` : ''}`, 2, c3('777'));

    // what kinds of work the day was made of: a bar, and the largest shares by name
    const kinds = Object.entries(total.kinds).sort((a, b) => b[1] - a[1]);
    const calls = kinds.reduce((sum, [, n]) => sum + n, 0);
    let counted = 0;
    let barX = left;
    for (const [kind, n] of kinds) {
      counted += n;
      const end = left + Math.round((counted / calls) * inner);
      rect(ctx, barX, y + 38, end - barX, 5, KIND_COLORS[kind] || KIND_COLORS.other);
      barX = end;
    }
    line(kinds.slice(0, 4).map(([kind, n]) => `${kindName(kind)} ${Math.round((n / calls) * 100)}%`).join(' · '), 4, c3('467'));

    // the busiest sessions; as many columns as the window has room for beside the names
    let columns = DAY_COLUMNS;
    while (columns.length > 1 && inner - columns.reduce((sum, column) => sum + column.w, 0) < 70) columns = columns.slice(0, -1);
    const nameW = inner - columns.reduce((sum, column) => sum + column.w, 0);
    const drawRow = (cells: Array<{text: string, w: number}>, name: string, nameColor: string, row: number, color: string) => {
      drawText(ctx, fitText(name, nameW - 4), left, y + 7 + row * 10, nameColor);
      let right = left + inner;
      for (const cell of cells) {
        drawText(ctx, cell.text, right, y + 7 + row * 10, color, { align: 'right' });
        right -= cell.w;
      }
    };
    drawRow(columns.map(column => ({ text: column.head, w: column.w })), 'СЕССИЯ', c3('445'), 6, c3('445'));
    rows.slice(0, DAY_ROWS).forEach((row, i) => {
      const name = [model.nameOfSession(row.id), row.project].filter(Boolean).join(' ') || 'СЕССИЯ';
      drawRow(columns.map(column => ({ text: column.value(row), w: column.w })), name, row.running ? c3('774') : c3('667'), 7 + i, c3('777'));
    });
    // the sessions that have no line here: those the window has no room for, and those the report does not list
    const more = Math.max(0, rows.length - DAY_ROWS) + day.unlisted;
    if (more) line(`И ЕЩЁ СЕССИЙ: ${more}`, 7 + DAY_ROWS, c3('445'));
    line('ЛЮБОЙ ЩЕЛЧОК ЗАКРЫВАЕТ ЭТО ОКНО', 14, c3('445'));
  }

  /**
   * A window in the middle of the sky.
   * @param lines the first one is the heading
   */
  drawNotice(ctx: CanvasRenderingContext2D, skin: Skin, width: number, height: number, lines: string[]) {
    const w = Math.min(width - 12, Math.max(...lines.map(textWidth)) + 16);
    const h = lines.length * 10 + 12;
    const x = Math.round((width - w) / 2);
    const y = Math.round((height - LAYOUT.panelH - h) / 2);
    skin.frame(ctx, x, y, w, h);
    lines.forEach((text, i) => drawText(ctx, fitText(text, w - 12), x + w / 2, y + 7 + i * 10, i ? c3('667') : c3('774'), { align: 'center' }));
  }

  /** @param ctx @param skin @param width @param height @param model */
  drawHelp(ctx: CanvasRenderingContext2D, skin: Skin, width: number, height: number, model: HudModel) {
    const w = Math.min(width - 8, 300);
    const inner = w - 14;
    // The window is as tall as what is in it. Its texts are broken into as many lines as its width
    // asks for (a phone's is narrow, and the weather lines carry the name of a city); where there is
    // room for fewer columns the legend has more rows; each part begins where the one above it ends.
    /** texts as the lines they take, each with the colour it is written in */
    const lines = (texts: string[], color: string): Array<[text: string, color: string]> => texts.flatMap(text => wrapText(text, inner)).map(text => [text, color]);
    const intro = lines(HELP_INTRO, c3('667'));
    const columns = w > 250 ? 3 : 2;
    const columnW = Math.floor(inner / columns);
    const legendTop = 17 + intro.length * 10 + 3;
    const notesTop = legendTop + Math.ceil(LEGEND.length / columns) * 12 + 5;
    const notes = [...lines(model.weatherHelp, c3('667')), ...lines(model.touch ? TOUCH_NOTES : keyNotes(model.sheetButton), c3('467')), ...lines(['ЛЮБОЙ ЩЕЛЧОК ЗАКРЫВАЕТ ЭТО ОКНО'], c3('445'))];
    const h = notesTop + notes.length * 10 + 4;
    const x = Math.round((width - w) / 2);
    const y = Math.max(16, Math.round((height - LAYOUT.panelH - h) / 2));
    skin.frame(ctx, x, y, w, h);
    this.regions.push({ x: 0, y: 0, w: width, h: height, action: { type: 'help' } });

    const line = (text: string, top: number, color: string) => drawText(ctx, text, x + 7, y + top, color);
    line('КАК ЭТО РАБОТАЕТ', 7, c3('774'));
    intro.forEach(([text, color], i) => line(text, 17 + i * 10, color));

    LEGEND.forEach(([icon, text], i) => {
      const cx = x + 7 + (i % columns) * columnW;
      const cy = y + legendTop + Math.floor(i / columns) * 12;
      skin.tile(ctx, cx, cy, 11, 11, c3('777'));
      drawIcon(ctx, icon, cx + 2, cy + 2, 0);
      drawText(ctx, fitText(text, columnW - 15), cx + 14, cy + 2, c3('777'));
    });

    notes.forEach(([text, color], i) => line(text, notesTop + i * 10, color));
  }
}
