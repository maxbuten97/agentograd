// What the page does besides staging the town, in the parts that need no browser:
//   public/js/ui/camera.ts    whom the camera watches and where it stands
//   public/js/ui/notices.ts   the scene in words, the notice of an empty town, the help about the weather

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Weather } from '../types/facts.ts';
import type { Actor } from '../public/js/sim/actor.ts';
import type { TownLimit } from '../public/js/sim/director.ts';

describe('the camera of the town', () => {
  let Camera: typeof import('../public/js/ui/camera.ts').Camera;
  let WORLD: typeof import('../public/js/world/map.ts').WORLD;

  before(async () => {
    [{ Camera }, { WORLD }] = await Promise.all([import('../public/js/ui/camera.ts'), import('../public/js/world/map.ts')]);
  });

  type Mode = Parameters<InstanceType<typeof Camera>['pick']>[0][number]['intent']['mode'];
  const actor = (id: string, mode: Mode, x = 100) => ({ id, x, intent: { mode } });
  const VIEW = 300;

  test('left to itself it watches whoever is most worth watching', () => {
    const camera = new Camera();
    const cast = [actor('a', 'sleep'), actor('b', 'work'), actor('c', 'leisure')];
    camera.pick(cast, null, 1000);
    assert.equal(camera.selectedId, 'b');
    // somebody begins to wait for the person: that is worth more than work
    cast[2] = actor('c', 'attention');
    camera.pick(cast, cast[1], 2000);
    assert.equal(camera.selectedId, 'c');
    // every stage of an agent's day has its worth
    const order: Mode[] = ['attention', 'work', 'supervise', 'break', 'leisure', 'home', 'sleep'];
    for (let i = 0; i < order.length - 1; i++) {
      const pair = [actor('lower', order[i + 1]), actor('higher', order[i])];
      const fresh = new Camera();
      fresh.pick(pair, null, 0);
      assert.equal(fresh.selectedId, 'higher', `${order[i]} before ${order[i + 1]}`);
    }
  });

  test('among equals it takes turns, staying with each for a while', () => {
    const camera = new Camera();
    const cast = [actor('a', 'work'), actor('b', 'work'), actor('c', 'sleep'), actor('d', 'work')];
    const watched = (now: number) => {
      camera.pick(cast, cast.find(one => one.id === camera.selectedId) || null, now);
      return camera.selectedId;
    };
    assert.equal(watched(0), 'a');
    assert.equal(watched(13999), 'a', 'its turn is not over');
    assert.equal(watched(14000), 'b');
    assert.equal(watched(20000), 'b');
    assert.equal(watched(28000), 'd', 'whoever is asleep has no turn');
    assert.equal(watched(42000), 'a', 'and round again');
    // the one it watched has left town: the next choice is made at once
    cast.shift();
    assert.equal(watched(43000), 'b');
    // alone, it is watched for good
    const alone = new Camera();
    const only = [actor('x', 'home')];
    for (const now of [0, 14000, 99000]) {
      alone.pick(only, alone.selectedId ? only[0] : null, now);
      assert.equal(alone.selectedId, 'x');
    }
  });

  test('an empty town has nobody to watch', () => {
    const camera = new Camera();
    camera.pick([actor('a', 'work')], null, 0);
    camera.pick([], null, 1000);
    assert.equal(camera.selectedId, null);
  });

  test('a person who picks somebody keeps them: the camera chooses nobody else until it is handed back', () => {
    const camera = new Camera();
    const cast = [actor('a', 'sleep'), actor('b', 'attention')];
    camera.select('a');
    assert.deepEqual([camera.selectedId, camera.auto, camera.follow], ['a', false, true]);
    camera.pick(cast, cast[0], 99000);
    assert.equal(camera.selectedId, 'a', 'not even for somebody who waits for the person');
    // a helper can be picked too: it is no agent of the cast, and is kept all the same
    camera.select('a/bot-1');
    camera.pick(cast, { id: 'a/bot-1', x: 0 } as { id: string }, 99000);
    assert.equal(camera.selectedId, 'a/bot-1');
    // whoever was picked has left town: nobody is watched, and nobody is chosen instead
    camera.pick(cast, null, 100000);
    assert.equal(camera.selectedId, null);

    // handed back, it chooses by itself again: at once when told so, otherwise when the turn is over
    camera.select('a');
    camera.release(true);
    camera.pick(cast, cast[0], 100500);
    assert.deepEqual([camera.selectedId, camera.auto], ['b', true]);

    const equals = [actor('a', 'work'), actor('b', 'work')];
    const patient = new Camera();
    patient.pick(equals, null, 0);
    patient.select('a');
    patient.release();
    patient.pick(equals, equals[0], 5000);
    assert.equal(patient.selectedId, 'a', 'it stays its turn with whom it has');
    const anew = new Camera();
    anew.pick(equals, null, 0);
    anew.select('a');
    anew.release(true);
    anew.pick(equals, equals[0], 5000);
    assert.equal(anew.selectedId, 'b');
  });

  test('the button of the automatic camera switches it off and on; switched on, it chooses anew', () => {
    const camera = new Camera();
    const cast = [actor('a', 'work'), actor('b', 'work')];
    camera.pick(cast, null, 0);
    camera.toggleAuto();
    assert.equal(camera.auto, false);
    camera.pick(cast, cast[0], 50000);
    assert.equal(camera.selectedId, 'a');
    camera.toggleAuto();
    assert.deepEqual([camera.auto, camera.follow], [true, true]);
    camera.pick(cast, cast[0], 50100);
    assert.equal(camera.selectedId, 'b');
  });

  test('it follows whom it watches a part of the way at a time, and never leaves the town', () => {
    const camera = new Camera();
    const target = actor('a', 'work', 400);
    camera.select('a');
    const want = 400 - VIEW / 2;
    let before = camera.x;
    // one picture later it has gone a small part of the way, and is nowhere near
    camera.move(1 / 60, target, VIEW);
    assert.ok(Math.abs((camera.x - before) / (want - before) - 3.5 / 60) < 1e-9, `it went ${(camera.x - before) / (want - before)} of the way in a sixtieth of a second`);
    before = camera.x;
    for (let i = 0; i < 200; i++) {
      camera.move(1 / 60, target, VIEW);
      assert.ok(Math.abs(camera.x - want) <= Math.abs(before - want), 'it only comes nearer');
      before = camera.x;
    }
    assert.ok(Math.abs(camera.x - want) < 0.5, `it has arrived: ${camera.x} of ${want}`);
    camera.move(10, actor('a', 'work', 400), VIEW);
    assert.equal(camera.x, want, 'a long pause is one step, not a leap beyond');

    // at the ends of the town it stops: a little past the last house, no further
    camera.move(10, actor('a', 'work', -500), VIEW);
    assert.equal(camera.x, -30);
    camera.move(10, actor('a', 'work', WORLD.w + 500), VIEW);
    assert.equal(camera.x, WORLD.w + 30 - VIEW);
    assert.equal(camera.within(123, VIEW), 123);
    // a view wider than the town keeps it in the middle
    const wide = WORLD.w + 200;
    assert.equal(camera.within(0, wide), -100);
    assert.equal(camera.within(5000, wide), -100);
    camera.move(1, null, wide);
    assert.equal(camera.x, -100);
  });

  test('a person who moves the town about takes the camera: it stays where it is put', () => {
    const camera = new Camera();
    const cast = [actor('a', 'work', 400)];
    camera.pick(cast, null, 0);
    camera.panTo(50, VIEW);
    assert.deepEqual([camera.x, camera.auto, camera.follow, camera.selectedId], [50, false, false, 'a']);
    camera.move(1, cast[0], VIEW);
    assert.equal(camera.x, 50, 'it does not go back to whom it watched');
    camera.panTo(-9999, VIEW);
    assert.equal(camera.x, -30);
    camera.panTo(99999, VIEW);
    assert.equal(camera.x, WORLD.w + 30 - VIEW);
    // picking somebody makes it follow again
    camera.select('a');
    camera.move(10, cast[0], VIEW);
    assert.equal(camera.x, 400 - VIEW / 2);
  });

  test('a town opened anew is watched from the beginning', () => {
    const camera = new Camera();
    assert.equal(camera.x, WORLD.w / 2);
    camera.select('a');
    camera.panTo(10, VIEW);
    camera.reset();
    assert.deepEqual([camera.selectedId, camera.auto, camera.follow], [null, true, true]);
  });
});

describe('what the page says in words', () => {
  let notices: typeof import('../public/js/ui/notices.ts');
  let weather: typeof import('../public/js/sim/weather.ts');

  before(async () => {
    [notices, weather] = await Promise.all([import('../public/js/ui/notices.ts'), import('../public/js/sim/weather.ts')]);
  });

  const NOON = new Date(2026, 10, 24, 12);
  const overcast: Weather = { sky: 'overcast', force: 0, tempC: 3, windKmh: 4, windFrom: 90, cloud: 100, snowCm: 0, south: false, sun: null, offsetMin: 420, at: NOON.getTime() };
  const agent = (name: string, more = {}) => ({
    kind: 'agent', name, arrived: true, spot: { zone: 'desk' }, intent: { mode: 'work', thinking: true },
    fact: { project: 'shop', phase: 'thinking', apiRetry: null, ended: null }, ...more,
  } as Actor<'agent'>);

  test('the scene for whoever cannot see it: a limit that holds the town up, the weather when it is known, then everybody', () => {
    const calendar = weather.airOf(null, NOON);
    const report = weather.airOf(overcast, NOON);
    const bot = { kind: 'bot', name: 'БОТ-1', arrived: false, spot: { zone: 'botbay' }, intent: { mode: 'work', thinking: true }, fact: { phase: 'thinking', apiRetry: null } } as Actor<'bot'>;
    const actors = [agent('БАЙТ'), agent('ПИНГ', { fact: { project: null, phase: 'thinking', apiRetry: null } }), bot];
    assert.deepEqual(notices.sceneLines({ actors, air: calendar, place: null, limit: null }), [
      'байт (shop): думает… — офис · за столом',
      'пинг (без проекта): думает… — офис · за столом',
      'бот-1, помощник: думает… — едет к терминалу',
    ]);
    assert.deepEqual(notices.sceneLines({ actors: [], air: report, place: 'Томск', limit: null }), ['погода (томск): +3° пасмурно']);
    assert.deepEqual(notices.sceneLines({ actors: [], air: report, place: null, limit: null }), ['погода: +3° пасмурно']);
    assert.deepEqual(notices.sceneLines({ actors: [], air: calendar, place: 'Томск', limit: null }), [], 'a guess by the calendar is not told as the weather');
    const limit = { kind: 'hours', model: null, resetsAt: 1, leftMs: 1, until: '14:00' } as TownLimit;
    assert.deepEqual(notices.sceneLines({ actors: [agent('БАЙТ')], air: report, place: 'Томск', limit }), [
      '5-часовой лимит до 14:00',
      'погода (томск): +3° пасмурно',
      'байт (shop): думает… — офис · за столом',
    ]);
    assert.deepEqual(notices.sceneLines({ actors: [], air: calendar, place: null, limit: { kind: 'model', model: 'claude-fable-5-2', resetsAt: null, leftMs: null, until: null } }), ['лимит fable 5.2 исчерпан']);
  });

  test('an empty town says why it is empty, and what to do about it; a town whose facts have stopped coming says that', () => {
    type TownArgs = Parameters<typeof notices.townNotice>[0];
    const source = (connected: boolean | null, more: Partial<TownArgs['source']> = {}): TownArgs['source'] => ({ denied: false, connected, lost: false, meta: { collector: { online: false, seenAt: null } }, ...more });
    const notice = (town: Partial<TownArgs>) => notices.townNotice({ demo: false, inTelegram: false, residents: 0, source: source(true), ...town });
    const heading = (town: Partial<TownArgs>) => (notice(town) || [null])[0];
    assert.equal(notice({ demo: true }), null, 'the demo is never empty');
    assert.equal(notice({ residents: 2 }), null);
    assert.equal(notice({ source: source(null) }), null, 'still asking');
    assert.equal(heading({ source: source(true, { denied: true }) }), 'ВХОД НЕ ПОДТВЕРЖДЁН');
    // nobody answers: on this computer that is the town's own program not running, and how to start it is said
    const here = ['ГОРОДОК НЕ ЗАПУЩЕН', 'ОТКРОЙТЕ ЯРЛЫК «АГЕНТОГРАД»', 'ИЛИ: NODE KEEPER.JS START'];
    const far = ['НЕТ СВЯЗИ С СЕРВЕРОМ', 'ПРОВЕРЬТЕ ИНТЕРНЕТ.'];
    assert.deepEqual(notice({ source: source(false) }), here, 'an empty town says so at once');
    assert.deepEqual(notice({ source: source(false), inTelegram: true }), far);
    // with residents on the screen it is said once the silence has lasted: they are only who was there when the facts last came
    assert.equal(notice({ residents: 2, source: source(false) }), null, 'a server that is being started again is back within a moment');
    assert.deepEqual(notice({ residents: 2, source: source(false, { lost: true }) }), here);
    assert.deepEqual(notice({ residents: 2, inTelegram: true, source: source(false, { lost: true }) }), far);
    assert.equal(notice({ residents: 2, demo: true, source: source(false, { lost: true }) }), null);
    assert.equal(heading({ source: source(false, { denied: true, lost: true }) }), 'ВХОД НЕ ПОДТВЕРЖДЁН', 'a sign-in that was refused is another matter');
    assert.deepEqual(notice({}), ['В ГОРОДЕ ПОКА НИКОГО', 'НЕДАВНИХ СЕССИЙ CLAUDE CODE НЕТ.', 'НАЧНИТЕ СЕССИЮ — ЖИТЕЛЬ ПОЯВИТСЯ САМ.', 'ИЛИ НАЖМИТЕ D: ДЕМО-РЕЖИМ', 'ГОРОД И TELEGRAM: КНОПКА ⚙ ВВЕРХУ']);
    // in Telegram it depends on the person's computer
    assert.equal(heading({ inTelegram: true }), 'КОМПЬЮТЕР НЕ ПОДКЛЮЧЁН');
    assert.equal(heading({ inTelegram: true, source: source(true, { meta: { collector: { online: false, seenAt: 5 } } }) }), 'КОМПЬЮТЕР НЕ НА СВЯЗИ');
    assert.deepEqual(notice({ inTelegram: true, source: source(true, { meta: { collector: { online: true, seenAt: 5 } } }) }), ['В ГОРОДЕ ПОКА НИКОГО', 'НЕДАВНИХ СЕССИЙ CLAUDE CODE НЕТ.', 'НАЧНИТЕ СЕССИЮ — ЖИТЕЛЬ ПОЯВИТСЯ САМ.']);
  });

  test('the help says whose weather the town has, and how to change that', () => {
    const help = (town: Partial<Parameters<typeof notices.weatherHelp>[0]>) => notices.weatherHelp({ demo: false, inTelegram: false, known: true, place: null, ...town });
    assert.deepEqual(help({ demo: true }), ['В ДЕМО ПОГОДА ВЫДУМАНА, КАК И ЖИТЕЛИ.']);
    assert.deepEqual(help({ known: false }), ['ПОГОДА НЕ ИЗВЕСТНА. ВАШ ГОРОД: КНОПКА ⚙ ВВЕРХУ']);
    assert.deepEqual(help({ known: false, inTelegram: true }), ['ПОГОДА НЕ ИЗВЕСТНА. ВАШ ГОРОД: СБОРЩИК С --CITY ГОРОД']);
    assert.deepEqual(help({ place: 'Томск' }), ['ПОГОДА: Томск, КАК ТАМ СЕЙЧАС (OPEN-METEO.COM).', 'НЕ ТОТ ГОРОД? КНОПКА ⚙ ВВЕРХУ']);
    assert.deepEqual(help({}), ['ПОГОДА — КАК СЕЙЧАС В ВАШЕМ ГОРОДЕ (OPEN-METEO.COM).', 'НЕ ТОТ ГОРОД? КНОПКА ⚙ ВВЕРХУ']);
    assert.deepEqual(help({ inTelegram: true, place: 'Томск' }), ['ПОГОДА: Томск, КАК ТАМ СЕЙЧАС (OPEN-METEO.COM).', 'НЕ ТОТ ГОРОД? СБОРЩИК С --CITY ГОРОД']);
    assert.deepEqual(help({ inTelegram: true }), ['ПОГОДА — КАК СЕЙЧАС В ВАШЕМ ГОРОДЕ (OPEN-METEO.COM).', 'ПОКАЗАТЬ ЕГО НАЗВАНИЕ: СБОРЩИК С --SHOW-CITY']);
  });
});
