// The signs of work over the heads of the agents (public/js/world/effects.ts): words that rise and
// fade. What is checked is that every word can be read: no two are ever drawn over each other,
// however many things an agent got done at one moment.

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';

import type { SheetEvent } from '../public/js/sim/events.ts';
import type { Actor } from '../public/js/sim/actor.ts';
import type { Presence } from '../public/js/sim/presence.ts';
import type { Spot } from '../public/js/world/map.ts';
import type { Activity } from '../types/facts.ts';

describe('words over the heads of the agents', () => {
  let Effects: typeof import('../public/js/world/effects.ts').Effects;
  let wordTop: typeof import('../public/js/world/effects.ts').wordTop;
  let font: typeof import('../public/js/gfx/font.ts');
  let Director: typeof import('../public/js/sim/director.ts').Director;
  let demo: typeof import('../public/js/data/demo.ts');
  let config: typeof import('../public/js/config.ts');

  before(async () => {
    const [effects, fontModule, director, demoModule, configModule] = await Promise.all([
      import('../public/js/world/effects.ts'), import('../public/js/gfx/font.ts'), import('../public/js/sim/director.ts'),
      import('../public/js/data/demo.ts'), import('../public/js/config.ts'),
    ]);
    ({ Effects, wordTop } = effects);
    font = fontModule;
    Director = director.Director;
    demo = demoModule;
    config = configModule;
  });

  type Word = InstanceType<typeof Effects>['words'][number];
  type Box = { left: number, right: number, top: number, bottom: number };

  /** The pixels a word covers right now, outline included; null while it has not appeared. */
  function boxOf(word: Word) {
    const top = wordTop(word);
    if (top === null) return null;
    const width = font.textWidth(word.text);
    const left = Math.round(word.x - width / 2);
    return { left: left - 1, right: left + width + 1, top: top - 1, bottom: top + font.GLYPH_H + 1 };
  }

  const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  /** The pairs of words that are drawn over each other at this moment. */
  function collisions(effects: InstanceType<typeof Effects>) {
    const shown = effects.words.map(word => ({ word, box: boxOf(word) })).filter(entry => entry.box);
    const found = [];
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) {
        if (overlap(shown[i].box!, shown[j].box!)) found.push(`«${shown[i].word.text}» and «${shown[j].word.text}»`);
      }
    }
    return found;
  }

  /**
   * Lets the effects run until no word is left, looking at every frame.
   * @returns for every word, the second it appeared at; and
   *          the largest number of words that were on the screen together
   */
  function watch(effects: InstanceType<typeof Effects>, { step = 1 / 60, seconds = 30, each = () => {} }: { step?: number, seconds?: number, each?: (time: number) => void } = {}): {seen: Map<string, number>, most: number} {
    const seen = new Map<string, number>();
    let most = 0;
    for (let time = 0; time <= seconds && effects.words.length; time += step) {
      const shown = effects.words.filter(word => wordTop(word) !== null);
      for (const word of shown) if (!seen.has(word.text)) seen.set(word.text, time);
      most = Math.max(most, shown.length);
      assert.deepEqual(collisions(effects), [], `at ${time.toFixed(2)} s`);
      each(time);
      effects.update(step);
    }
    assert.equal(effects.words.length, 0, 'every word goes out in the end');
    return { seen, most };
  }

  test('a text can be measured where there is nothing to paint on', () => {
    assert.equal(font.textWidth(''), 0);
    assert.equal(font.textWidth('A'), 5);
    assert.equal(font.textWidth('AB'), 11);
    assert.equal(font.textWidth('ab'), 11, 'there is no lower case');
    assert.equal(font.textWidth('✓ app.js'), font.textWidth('✓ APP.JS'));
    assert.equal(font.fitText('ОЧЕНЬ ДЛИННОЕ НАЗВАНИЕ ФАЙЛА', 60).endsWith('…'), true);
    assert.ok(font.textWidth(font.fitText('ОЧЕНЬ ДЛИННОЕ НАЗВАНИЕ ФАЙЛА', 60)) <= 60);
  });

  test('one word appears at once, rises and goes out', () => {
    const effects = new Effects();
    assert.equal(effects.word(100, 50, '✓ app.js', 'good'), true);
    const [word] = effects.words;
    assert.equal(wordTop(word), 50);
    effects.update(0.8);
    const risen = 50 - wordTop(effects.words[0])!;
    assert.ok(risen >= 8 && risen <= 12, `risen ${risen} px in half its life`);
    const { seen } = watch(effects);
    assert.equal(seen.size, 1);
  });

  test('two things done at one moment: their words come one after the other and are never drawn over each other', () => {
    // (the check itself: two words put in one place by hand, as they used to be, are seen as drawn over each other)
    const glued = new Effects();
    glued.word(100, 50, '✓ app.js', 'good');
    glued.words.push({ ...glued.words[0], text: '✓ server.ts' });
    assert.deepEqual(collisions(glued), ['«✓ app.js» and «✓ server.ts»']);

    const effects = new Effects();
    effects.word(100, 50, '✓ app.js', 'good');
    effects.word(100, 50, '✓ server.ts', 'good');
    assert.equal(wordTop(effects.words[0]), 50);
    assert.equal(wordTop(effects.words[1]), null, 'the second waits for its place');
    const { seen, most } = watch(effects);
    assert.deepEqual([...seen.keys()], ['✓ app.js', '✓ server.ts']);
    assert.equal(seen.get('✓ app.js'), 0);
    assert.ok(seen.get('✓ server.ts')! > 0.5 && seen.get('✓ server.ts')! < 1.2, `the second came at ${seen.get('✓ server.ts')}`);
    assert.equal(most, 2, 'for a while both are read together, one above the other');
  });

  test('the same words said twice are two words', () => {
    const effects = new Effects();
    effects.word(100, 50, '✓', 'good');
    effects.word(100, 50, '✓', 'good');
    let both = 0;
    watch(effects, { each: () => { both = Math.max(both, effects.words.filter(word => wordTop(word) !== null).length); } });
    assert.equal(both, 2);
  });

  test('five at once keep their order and their distance', () => {
    const effects = new Effects();
    const names = ['✓ a.js', '✓ b.js', '✓ c.js', '✓ d.js', '✓ e.js'];
    const said = names.map(name => effects.word(100, 50, name, 'good'));
    assert.deepEqual(said, [true, true, true, true, true]);
    const { seen } = watch(effects);
    assert.deepEqual([...seen.keys()], names);
    const times = [...seen.values()];
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] > 0.5, `${names[i]} came ${times[i] - times[i - 1]} s after the one before`);
  });

  test('words in different places do not wait for each other', () => {
    const effects = new Effects();
    effects.word(100, 50, '✓ app.js', 'good');
    effects.word(300, 50, '✓ server.ts', 'good'); // another agent, far to the side
    effects.word(100, 120, '✓ cart.ts', 'good'); // another floor
    assert.deepEqual(effects.words.map(wordTop), [50, 50, 120]);
    watch(effects);
  });

  test('neighbours whose words would touch take turns; those who stand apart do not', () => {
    const wide = '✓ long-name.tsx';
    const width = font.textWidth(wide);
    const touching = new Effects();
    touching.word(100, 50, wide, 'good');
    assert.equal(touching.words[0].text, wide, 'short enough not to be cut');
    touching.word(100 + width - 4, 50, wide, 'good');
    assert.equal(wordTop(touching.words[1]), null);
    watch(touching);

    const apart = new Effects();
    apart.word(100, 50, wide, 'good');
    apart.word(100 + width + 8, 50, wide, 'good');
    assert.equal(wordTop(apart.words[1]), 50);
    watch(apart);

    // a name too long for a word is cut, and it is the cut word that takes up room
    const cut = new Effects();
    cut.word(100, 50, '✓ a-very-long-name-of-a-file-indeed.tsx', 'good');
    assert.ok(cut.words[0].text.endsWith('…') && font.textWidth(cut.words[0].text) <= 110);
    cut.word(100 + 118, 50, '✓ a-very-long-name-of-a-file-indeed.tsx', 'good');
    assert.equal(wordTop(cut.words[1]), 50);
    watch(cut);
  });

  test('a word that begins a little above or below another one keeps clear of it too', () => {
    for (const lift of [-9, -6, -3, 3, 6, 9]) {
      const effects = new Effects();
      effects.word(100, 50, '✓ app.js', 'good');
      effects.update(0.3);
      effects.word(100, 50 + lift, 'ОТЧЁТ', 'cheer');
      watch(effects);
    }
    // a word of a robot beside the agent begins ten pixels lower: far enough to rise together
    const effects = new Effects();
    effects.word(100, 50, '✓ app.js', 'good');
    effects.word(106, 60, 'ОТЧЁТ', 'cheer');
    assert.deepEqual(effects.words.map(wordTop), [50, 60]);
    watch(effects);
  });

  test('agents stand between pixels, speak in turn and end their turns: no two words are ever drawn over each other', () => {
    // (an agent on the stairs or in the lift is at a fraction of a pixel, and so is what it says)
    const random = (() => { let seed = 20261123; return () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32); })();
    let said = 0;
    let shown = 0;
    let together = 0;
    // a picture every sixtieth of a second, every thirtieth, and as rarely as a slow machine draws
    for (const step of [1 / 60, 1 / 30, 0.1, 0.37]) {
      for (let round = 0; round < 40; round++) {
        const effects = new Effects();
        const seen = new Set<Word>();
        for (let time = 0; time < 14; time += step) {
          // a dozen words in the first seconds, from three speakers standing a few pixels apart in both directions
          if (time < 6 && random() < 4 * step) {
            said++;
            const final = random() < 0.2;
            effects.word(100 + random() * 30, 50 + random() * 14, final ? 'ГОТОВО!' : '✓ a.js', 'good', { from: `agent-${Math.floor(random() * 3)}`, final });
          }
          const visible = effects.words.filter(word => wordTop(word) !== null);
          for (const word of visible) seen.add(word);
          together = Math.max(together, visible.length);
          assert.deepEqual(collisions(effects), [], `a picture every ${step.toFixed(3)} s, round ${round}, at ${time.toFixed(2)} s`);
          effects.update(step);
        }
        assert.equal(effects.words.length, 0, `round ${round}: every word goes out in the end`);
        shown += seen.size;
      }
    }
    assert.ok(said > 1500, `${said} words said`);
    assert.ok(shown > said / 3, `${shown} of ${said} words were shown`);
    assert.ok(together >= 3, `at most ${together} words were on the screen at once: the test saw too little`);
  });

  test('a word that cannot get a line clear of another waits until that one has gone out: not a picture sooner', () => {
    // A word begins well below the place of the next one and has risen most of the way when the next
    // is said: it cannot get a whole line above in the life it has left, so the next word waits for
    // it to go out. The two must never share a picture, however the fractions of a second add up.
    let waited = 0;
    for (const step of [1 / 60, 1 / 50, 1 / 30, 1 / 24, 0.1]) {
      for (const below of [11, 12, 13, 14, 17]) {
        for (let frames = 1; frames * step < 1.5; frames++) {
          const effects = new Effects();
          effects.word(100, 50 + below, '✓ a.js', 'good');
          for (let i = 0; i < frames; i++) effects.update(step);
          effects.word(100, 50, '✓ b.js', 'good');
          if (wordTop(effects.words.at(-1)!) === null) waited++;
          for (let time = 0; time < 4 && effects.words.length; time += step) {
            assert.deepEqual(collisions(effects), [], `a picture every ${step.toFixed(4)} s, the first word ${below} px lower and ${frames} pictures old`);
            effects.update(step);
          }
          assert.equal(effects.words.length, 0);
        }
      }
    }
    assert.ok(waited > 100, `the second word had to wait in ${waited} cases only`);
  });

  test('a word said while others are waiting takes its turn after them, however much later it is said', () => {
    const effects = new Effects();
    effects.word(100, 50, '✓ a.js', 'good');
    effects.word(100, 50, '✓ b.js', 'good');
    const order: string[] = [];
    let said = false;
    watch(effects, {
      each: time => {
        if (!said && time >= 0.2) {
          said = true;
          effects.word(100, 50, '✓ c.js', 'good');
        }
        for (const word of effects.words) if (wordTop(word) !== null && !order.includes(word.text)) order.push(word.text);
      },
    });
    assert.deepEqual(order, ['✓ a.js', '✓ b.js', '✓ c.js']);
  });

  test('the word that ends a turn does not wait behind the list of what was done: what its speaker had not got to say is dropped', () => {
    const effects = new Effects();
    for (const name of ['a.js', 'b.js', 'c.js', 'd.js']) effects.word(100, 50, `✓ ${name}`, 'good', { from: 'байт' });
    assert.equal(effects.word(100, 50, 'ГОТОВО!', 'cheer', { from: 'байт', final: true }), true);
    assert.deepEqual(effects.words.map(word => word.text), ['✓ a.js', 'ГОТОВО!'], 'the one on the screen stays, the waiting ones are dropped');
    const { seen } = watch(effects);
    assert.ok(seen.get('ГОТОВО!')! > 0.5 && seen.get('ГОТОВО!')! < 1.2, `it came at ${seen.get('ГОТОВО!')}`);

    // what the speaker says after the end of the turn is of the next turn: it takes its turn as usual
    const next = new Effects();
    next.word(100, 50, 'ГОТОВО!', 'cheer', { from: 'байт', final: true });
    next.word(100, 50, '✓ new.js', 'good', { from: 'байт' });
    assert.deepEqual(watch(next).seen.size, 2);
  });

  test('the end of one agent\'s turn takes nothing from anybody else: not on another floor, not at the next desk', () => {
    // an agent at its desk has saved three files; an agent in the room right above ends its turn, and one right below
    const floors = new Effects();
    for (const name of ['a.js', 'b.js', 'c.js']) floors.word(670, 100, `✓ ${name}`, 'good', { from: 'desk' });
    floors.word(672, 100 - 48, 'ГОТОВО!', 'cheer', { from: 'above', final: true });
    floors.word(666, 100 + 48, 'СБОЙ', 'bad', { from: 'below', final: true });
    assert.deepEqual(floors.words.map(word => [word.text, wordTop(word) !== null]),
      [['✓ a.js', true], ['✓ b.js', false], ['✓ c.js', false], ['ГОТОВО!', true], ['СБОЙ', true]], 'nobody on another floor is in the way: nothing waits for them, nothing gives way to them');
    assert.deepEqual([...watch(floors).seen.keys()].sort(), ['ГОТОВО!', 'СБОЙ', '✓ a.js', '✓ b.js', '✓ c.js']);

    // the neighbour at the next desk, 36 pixels away, ends its turn: its word goes first, the files follow, none is lost
    const desks = new Effects();
    for (const name of ['app.tsx', 'server.ts', 'cart.ts']) desks.word(200, 100, `✓ ${name}`, 'good', { from: 'байт' });
    desks.word(236, 100, 'ГОТОВО!', 'cheer', { from: 'пинг', final: true });
    const { seen } = watch(desks);
    assert.deepEqual([...seen.keys()], ['✓ app.tsx', 'ГОТОВО!', '✓ server.ts', '✓ cart.ts']);
    assert.ok(seen.get('ГОТОВО!')! < 1.2, `the neighbour's word came at ${seen.get('ГОТОВО!')}`);

    // the same without names for the speakers: nobody's words are taken for the speaker's own
    const nameless = new Effects();
    for (const name of ['a.js', 'b.js']) nameless.word(200, 100, `✓ ${name}`, 'good');
    nameless.word(200, 100, 'ГОТОВО!', 'cheer', { final: true });
    assert.deepEqual([...watch(nameless).seen.keys()], ['✓ a.js', 'ГОТОВО!', '✓ b.js']);
  });

  test('the last words of several speakers in one place each get their turn, in the order they were said', () => {
    const effects = new Effects();
    effects.word(200, 100, '✓ a.js', 'good', { from: 'байт' });
    effects.word(200, 100, '✓ b.js', 'good', { from: 'байт' });
    effects.word(205, 100, 'СТОП', 'calm', { from: 'пинг', final: true });
    effects.word(200, 100, 'ГОТОВО!', 'cheer', { from: 'байт', final: true });
    assert.deepEqual(effects.words.map(word => word.text), ['✓ a.js', 'СТОП', 'ГОТОВО!'], 'the last word of one speaker is not dropped for the last word of another');
    const { seen } = watch(effects);
    assert.deepEqual([...seen.keys()], ['✓ a.js', 'СТОП', 'ГОТОВО!']);
    assert.ok(seen.get('ГОТОВО!')! < 2, `it came at ${seen.get('ГОТОВО!')}`);
  });

  test('a stream of words faster than they can be read: the place does not fall behind, the surplus is not said', () => {
    const effects = new Effects();
    const said = [];
    for (let i = 0; i < 12; i++) said.push(effects.word(100, 50, `✓ file-${i}.js`, 'good', { from: 'байт' }));
    assert.equal(said[0], true);
    assert.equal(said.at(-1), false);
    const kept = said.filter(Boolean).length;
    assert.ok(kept >= 4 && kept <= 6, `${kept} words kept`);
    assert.equal(effects.words.length, kept);
    const { seen } = watch(effects);
    assert.equal(seen.size, kept, 'every word that got a turn was shown');
    assert.ok(Math.max(...seen.values()) <= 3.3, 'nothing is said more than a few seconds late');

    // a place full of somebody else's words: the last word of a turn is said all the same, and soon;
    // those it went before follow it as far as they are still news
    for (let i = 0; i < 12; i++) effects.word(100, 50, `✓ file-${i}.js`, 'good', { from: 'байт' });
    const waiting = effects.words.length - 1;
    assert.ok(waiting >= 3);
    assert.equal(effects.word(104, 50, 'СБОЙ', 'bad', { from: 'пинг', final: true }), true);
    const after = watch(effects).seen;
    assert.ok(after.get('СБОЙ')! > 0.5 && after.get('СБОЙ')! < 1.2, `it came at ${after.get('СБОЙ')}`);
    assert.ok(after.size >= waiting && after.size <= waiting + 2, `${after.size} words shown of ${waiting + 2}`);
    assert.ok(Math.max(...after.values()) <= 3.3);
  });

  test('every word that gets a turn is shown: the town is never so full that one is pushed out', () => {
    // eight agents far from each other say five words each at one moment
    const effects = new Effects();
    const accepted = [];
    for (let agent = 0; agent < 8; agent++) {
      for (let i = 0; i < 5; i++) if (effects.word(100 + agent * 200, 50, `✓ ${agent}-${i}`, 'good', { from: `agent-${agent}` })) accepted.push(`✓ ${agent}-${i}`);
    }
    assert.equal(accepted.length, 40);
    assert.deepEqual([...watch(effects).seen.keys()].sort(), [...accepted].sort());

    // a town with more words than it can hold takes no more of them, and loses none it has taken
    const full = new Effects();
    const taken = [];
    for (let place = 0; place < 200; place++) {
      const text = `✓ ${place}`;
      if (full.word(place * 300, 50, text, 'good')) taken.push(text);
    }
    assert.ok(taken.length >= 40 && taken.length < 200, `${taken.length} words taken`);
    assert.equal(full.word(-900, 50, '✓ one more', 'good'), false);
    // (the last word of a turn is said even then)
    assert.equal(full.word(-900, 50, 'ГОТОВО!', 'cheer', { final: true }), true);
    assert.deepEqual([...watch(full).seen.keys()].sort(), [...taken, 'ГОТОВО!'].sort());
  });

  test('a word from nowhere is not said, and holds nothing up', () => {
    const effects = new Effects();
    effects.word(100, 50, '✓ a.js', 'good');
    for (const [x, y] of [[100, NaN], [NaN, 50], [NaN, NaN], [100, Infinity], [-Infinity, 50], [100, undefined], ['100', 50], [100, null]] as Array<[never, never]>) {
      assert.equal(effects.word(x, y, '✓ lost.js', 'good'), false, `${x}, ${y}`);
      assert.equal(effects.word(x, y, 'ГОТОВО!', 'cheer', { final: true }), false, `${x}, ${y}, the last word`);
    }
    assert.equal(effects.words.length, 1);
    assert.equal(effects.word(100, 50, '✓ b.js', 'good'), true);
    assert.equal(watch(effects).seen.size, 2);
  });

  test('the director: what an agent did between two looks is said in its own voice, and the end of its turn is its last word', () => {
    const director = new Director(config.TIERS.demo);
    // (a part of an agent — where it stands and what it is at: as far as the director looks at one when it has it react — taken for a whole one)
    const actorAt = (id: string, x: number) => ({
      id, hidden: false, x, y: 100, facing: 1, arrived: true, spot: { zone: 'desk' } as Spot, name: id.toUpperCase(),
      intent: { mode: 'break' } as Presence, reactWith: () => {}, reacting: () => false,
    } as Partial<Actor<'agent'>> as Actor<'agent'>);
    const actor = actorAt('байт', 200);
    const neighbour = actorAt('пинг', 236);
    const saved = (name: string): SheetEvent => ({ type: 'finished', call: { id: name, kind: 'code', detail: name, detailType: 'file', failed: false } as Activity });
    const failed = (name: string): SheetEvent => ({ type: 'finished', call: { id: name, kind: 'code', detail: name, detailType: 'file', failed: true } as Activity });
    const ran = (id: string): SheetEvent => ({ type: 'finished', call: { id, kind: 'terminal', detail: 'npm test', detailType: 'text', failed: false } as Activity });
    const texts = () => director.effects.words.map(word => word.text);
    const clear = () => { director.effects.words.length = 0; };

    // two files saved between two looks are two words, both readable
    director.react(actor, [saved('hud.ts'), saved('main.ts')]);
    assert.deepEqual(texts(), ['✓ hud.ts', '✓ main.ts']);
    assert.deepEqual(director.effects.words.map(word => [word.from, word.final]), [['байт', false], ['байт', false]]);
    const { seen, most } = watch(director.effects);
    assert.equal(seen.size, 2);
    assert.equal(most, 2);

    // every way a turn ends is the last word: it drops what the agent had not got to say
    for (const [event, word] of [['turnDone', 'ГОТОВО!'], ['turnBroken', 'СБОЙ'], ['turnStopped', 'СТОП']] as Array<[SheetEvent['type'], string]>) {
      director.react(actor, [saved('hud.ts'), saved('main.ts'), ran('t1'), { type: event } as SheetEvent]);
      assert.deepEqual(texts(), ['✓ hud.ts', word], event);
      assert.equal(director.effects.words.at(-1)!.final, true, event);
      clear();
    }

    // a failure is one of the things done: it waits its turn like the rest
    director.react(actor, [saved('hud.ts'), failed('main.ts'), ran('t1')]);
    assert.deepEqual(texts(), ['✓ hud.ts', 'ОЙ! main.ts', '✓']);
    assert.deepEqual(director.effects.words.map(word => word.final), [false, false, false]);
    assert.deepEqual([...watch(director.effects).seen.keys()], ['✓ hud.ts', 'ОЙ! main.ts', '✓']);

    // the neighbour at the next desk ends its turn while this agent's words are waiting: none of them is lost
    director.react(actor, [saved('app.tsx'), saved('server.ts'), saved('cart.ts')]);
    director.react(neighbour, [{ type: 'turnDone' }]);
    assert.deepEqual([...watch(director.effects).seen.keys()], ['✓ app.tsx', 'ГОТОВО!', '✓ server.ts', '✓ cart.ts']);
  });

  test('a whole demo day: whatever the agents do, no word is ever drawn over another', () => {
    const start = new Date(2026, 6, 15, 12).getTime();
    const source = new demo.DemoSource(start);
    const director = new Director(config.TIERS.demo);
    const STEP = 0.1;
    let words = 0;
    let together = 0;
    const known = new Set<Word>();
    for (let second = 0; second < 300; second += STEP) {
      const now = start + second * 1000;
      if (Math.round(second / STEP) % 2 === 0) director.cast(source.read(now), now);
      director.update(STEP);
      const shown = director.effects.words.filter(word => wordTop(word) !== null);
      for (const word of shown) {
        if (!known.has(word)) words++;
        known.add(word);
      }
      together = Math.max(together, shown.length);
      assert.deepEqual(collisions(director.effects), [], `second ${second.toFixed(1)}`);
    }
    assert.ok(words > 40, `only ${words} words in five minutes of the demo`);
    assert.ok(together >= 2, 'the demo never had two words on the screen at once: the test saw nothing');
  });

  test('the sheets of the demo say when a turn ended, as those of a real session do: while it is over, and not while one runs', () => {
    const start = new Date(2026, 6, 15, 12).getTime();
    const source = new demo.DemoSource(start);
    let over = 0;
    let running = 0;
    for (let second = 0; second < 300; second += 0.5) {
      for (const fact of source.read(start + second * 1000)) {
        const what = `${fact.id} at second ${second}`;
        if (fact.phase === 'done') {
          // (nothing is written to a session of the demo after its turn: the turn ended with its last entry)
          assert.equal(fact.endedAt, fact.lastEventAt, what);
          over++;
        } else {
          assert.equal(fact.endedAt, null, what);
          running++;
        }
      }
    }
    assert.ok(over > 100 && running > 100, `the test saw ${over} sheets of a turn that is over and ${running} of one that runs`);
  });
});
