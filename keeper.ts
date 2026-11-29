#!/usr/bin/env node
/**
 * Агентоград — the keeper: what the project runs on this computer, kept running.
 *
 *   node keeper.ts                    keeps the programs running here, in this window (Ctrl+C stops them)
 *   node keeper.ts start              the same in the background, without a window
 *   node keeper.ts stop               stops what runs in the background
 *   node keeper.ts restart [names]    starts programs anew there, with the settings they find now
 *   node keeper.ts status             what runs there, and whether it starts with Windows
 *   node keeper.ts open               shows the town in a window of its own (and starts it first, if need be)
 *   node keeper.ts autostart on|off   starts it in the background whenever you log on to Windows; or no longer
 *   node keeper.ts shortcut on|off    «Агентоград» on the desktop and in the Start menu, which does `open`; or no longer
 *   node keeper.ts install            all of that at once: shortcuts, starting with Windows, running, and the window
 *   node keeper.ts uninstall          none of it any longer
 *   node keeper.ts pack [--with-node] makes an installer that carries the program to another computer (keeper/installer.ts)
 *
 * The programs are the local town, the Telegram side and the collector (keeper/programs.ts); the
 * names of those to keep may follow `start` and `autostart on`. Each is started again when it stops
 * by itself, and what it prints goes into a journal of its own under data/keeper/logs.
 */

import fs from 'fs';
import path from 'path';
import { ROOT, PROGRAMS, programsFor, isProgram, UnknownProgram } from './keeper/programs.ts';
import { startInBackground } from './keeper/background.ts';
import { Supervisor } from './keeper/supervisor.ts';
import { Journal } from './keeper/journal.ts';
import { stateDir, ask, listen, NoAnswer } from './keeper/control.ts';
import { statusLines, programLines, codeWords } from './keeper/report.ts';
import { Unsupported, Failed } from './keeper/shortcut.ts';
import * as autostart from './keeper/autostart.ts';
import * as desktop from './keeper/desktop.ts';
import { show } from './keeper/window.ts';
import * as installer from './keeper/installer.ts';
import * as icon from './server/icon.ts';
import config from './server/config.ts';
import { placeOf, setLetters, HooksError } from './server/letters.ts';
import type { Answers } from './keeper/control.ts';

const HELP = `Агентоград, смотритель: держит запущенными городок, Telegram-часть и сборщик на этом компьютере.

  node keeper.ts                    запустить здесь, в этом окне (Ctrl+C останавливает)
  node keeper.ts start              запустить в фоне, без окна
  node keeper.ts stop               остановить то, что работает в фоне
  node keeper.ts restart            запустить программы заново, с теми настройками, что есть сейчас
  node keeper.ts status             что сейчас работает и включён ли автозапуск
  node keeper.ts open               открыть городок в собственном окне (и запустить его, если он не запущен)
  node keeper.ts autostart on       запускать в фоне при каждом входе в Windows
  node keeper.ts autostart off      больше не запускать
  node keeper.ts shortcut on        ярлыки «Агентоград» на рабочем столе и в меню «Пуск»: открывают городок
  node keeper.ts shortcut off       убрать эти ярлыки
  node keeper.ts install            всё сразу: ярлыки, автозапуск, запуск в фоне и окно городка
  node keeper.ts uninstall          убрать всё это: остановить, выключить автозапуск, убрать ярлыки
  node keeper.ts pack               собрать установщик для другого компьютера (с --with-node: вместе с Node.js)

После start, restart и autostart on можно назвать программы: ${Object.keys(PROGRAMS).join(', ')}
(без названий — все). Программа, которая перестала работать, запускается снова; та, которой
не хватает настроек (нет токена бота, нет кода сборщика), пишет об этом в журнал и не запускается,
пока настройки не появятся (их задают в самом городке: кнопка с шестерёнкой) и её не запустят заново.
Журналы: ${path.join('data', 'keeper', 'logs')}.`;

/** How long a keeper started in the background gets to answer before it is taken for not started. */
const START_MS = 15000;
/** How long the town gets to answer, once it was started, before its window is given up. */
const TOWN_MS = 20000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The address of the town on this computer (the port is the one server.ts takes: server/config.ts). */
const townUrl = () => `http://localhost:${config.port}`;

/** Whether the town answers at its address: its own answer to "health", not that of whatever else may hold the port. */
async function townAnswers() {
  try {
    const response = await fetch(`http://127.0.0.1:${config.port}/api/health`, { signal: AbortSignal.timeout(2000) });
    return response.ok && typeof (await response.json() as {trackedTranscripts?: unknown}).trackedTranscripts === 'number';
  } catch (err) {
    return false; // (nobody there, or not the town)
  }
}

/** Keeps the programs running in this process, until it is told to stop. */
async function run(names: string[]) {
  const programs = programsFor(names);
  const dir = stateDir();
  const journal = new Journal(path.join(dir, 'logs'));
  const since = Date.now();
  /** why the journals are not being written, when they are not: said in the answer to "status" */
  let journalError: string|null = null;
  const note = (name: string, line: string) => {
    try {
      journal.write(name, line);
      journalError = null;
    } catch (err) {
      // a journal that cannot be written must not stop what it is the journal of
      // (what the file system refuses with is an Error)
      if (journalError === null) console.error(`[смотритель] журнал не пишется: ${(err as Error).message}`);
      journalError = (err as Error).message;
    }
  };
  const say = (text: string) => {
    note('keeper', text);
    console.log(`[смотритель] ${text}`);
  };
  const supervisor = new Supervisor({
    programs,
    cwd: ROOT,
    heard: (name, line) => {
      note(name, line);
      console.log(`[${name}] ${line}`);
    },
    say,
  });

  /** the stopping of the programs, once it has begun: asked for twice, it is done once */
  let stopped: Promise<void>|null = null;
  const stopAll = (why: string) => {
    if (!stopped) {
      say(`останавливаю программы: ${why}.`);
      stopped = supervisor.stop();
    }
    return stopped;
  };

  try {
    await listen<Answers>(dir, async (question, said) => {
      if (question === 'status') return { pid: process.pid, since, logs: journal.dir, journalError, programs: supervisor.status() };
      if (question === 'stop') {
        await stopAll('так велено');
        return { stopped: true };
      }
      if (question === 'restart') {
        // Each is described anew: what a program is started with depends on its settings (whether
        // there is a file of secrets to hand it), and those are what has changed.
        // (which ones is said by their names; none named: all that are kept. What is no list of names asks for nothing.)
        const named = Array.isArray(said.programs) && said.programs.every(name => typeof name === 'string') ? said.programs : null;
        if (!named) return { error: 'не сказано, какие программы запустить заново' };
        const specs = programsFor(named).filter(spec => programs.some(program => program.name === spec.name));
        if (specs.length) say(`запускаю заново: ${specs.map(spec => spec.title).join(', ')} (так велено).`);
        return { restarted: await supervisor.restart(specs), programs: supervisor.status() };
      }
      return { error: 'смотритель не знает такого вопроса' };
    }, question => {
      if (question === 'stop') process.exit(0);
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    console.error('Смотритель уже работает. Что запущено: node keeper.ts status. Остановить: node keeper.ts stop.');
    process.exit(1);
  }

  say(`запускаю: ${programs.map(program => program.title).join(', ')}.`);
  supervisor.start();
  // (Ctrl+C; a request to end; and, on Windows, the window being closed)
  const leave = () => stopAll('окно закрывают').then(() => process.exit(0));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, leave);
}

/** What `status` prints about starting with Windows; nothing where that is not arranged. */
function autostartLine() {
  if (process.platform !== 'win32') return [];
  try {
    return [autostart.read() ? 'Автозапуск при входе в Windows включён (выключить: node keeper.ts autostart off).' : 'Автозапуск при входе в Windows выключен (включить: node keeper.ts autostart on).'];
  } catch (err) {
    if (!(err instanceof Failed)) throw err;
    // (what runs is known all the same: the answer about it is not lost over this)
    return [`Включён ли автозапуск, узнать не удалось: ${err.message}.`];
  }
}

function printStatus(status: Answers['status']) {
  for (const line of statusLines(status, Date.now())) console.log(line);
  if (status.journalError) console.log(`Журналы сейчас не пишутся: ${status.journalError}`);
}

/** Starts the keeper in the background and waits until it answers. */
async function start(names: string[]) {
  programsFor(names); // (a wrong name is said here, to the person, and not in a journal nobody is looking at)
  const dir = stateDir();
  const running = await ask(dir, 'status');
  if (running) {
    console.log('Уже работает:');
    printStatus(running);
    return 0;
  }
  // of its own: it has no window, and goes on whatever becomes of this program and of whoever started this program
  const { own, why } = startInBackground(process.execPath, [import.meta.filename, 'run', ...names], { cwd: ROOT });
  for (const deadline = Date.now() + START_MS; Date.now() < deadline;) {
    await pause(200);
    const status = await ask(dir, 'status').catch(() => null);
    if (status) {
      printStatus(status);
      console.log('Остановить: node keeper.ts stop');
      if (!own) console.log(`Запустить смотрителя отдельно от этого окна не вышло (${why}): если программа, из которой он запущен, завершит свои процессы, он завершится вместе с ними.`);
      return 0;
    }
  }
  console.error(`Смотритель не ответил за ${START_MS / 1000} с. Что он успел написать: ${path.join(dir, 'logs', 'keeper.log')}`);
  return 1;
}

async function stop() {
  const reply = await ask(stateDir(), 'stop');
  console.log(reply ? 'Остановлено: в фоне больше ничего не работает.' : 'В фоне ничего и не работало.');
  return 0;
}

/** Has the keeper in the background start programs anew: with the settings they find now. */
async function restart(names: string[]) {
  programsFor(names); // (a wrong name is said here, to the person)
  const reply = await ask(stateDir(), 'restart', 60000, { programs: names });
  if (!reply) {
    console.log('В фоне ничего не работает. Запустить: node keeper.ts start');
    return 1;
  }
  if (reply.error !== undefined) {
    console.error(`Смотритель не перезапустил программы: ${reply.error}`);
    return 1;
  }
  const titles = reply.restarted.filter(isProgram).map(name => PROGRAMS[name].title);
  console.log(titles.length ? `Запущено заново: ${titles.join(', ')}.` : 'Смотритель в фоне запущен без этих программ: перезапускать нечего.');
  for (const line of programLines(reply.programs, Date.now())) console.log(line);
  return titles.length ? 0 : 1;
}

async function status() {
  const answer = await ask(stateDir(), 'status');
  if (answer) printStatus(answer);
  else console.log('В фоне ничего не работает. Запустить: node keeper.ts start');
  for (const line of autostartLine()) console.log(line);
  return 0;
}

/** @param to what was said after `autostart`: 'on' or 'off', when it was said rightly */
async function switchAutostart(to: string|undefined, names: string[]) {
  if (to === 'on') {
    programsFor(names);
    const { link } = autostart.enable(autostart.shortcutFor({ node: process.execPath, script: import.meta.filename, cwd: ROOT, names }));
    console.log(`Автозапуск включён: при входе в Windows Агентоград запустится в фоне. Ярлык: ${link}`);
    if (!(await ask(stateDir(), 'status'))) console.log('Сейчас в фоне ничего не работает. Запустить, не дожидаясь входа: node keeper.ts start');
    return 0;
  }
  if (to === 'off') {
    const removed = autostart.disable();
    console.log(removed ? `Автозапуск выключен: ярлык ${removed.link} удалён.` : 'Автозапуск и не был включён.');
    if (await ask(stateDir(), 'status')) console.log('То, что работает сейчас, продолжает работать. Остановить: node keeper.ts stop');
    return 0;
  }
  console.error(`После autostart нужно on или off.\n\n${HELP}`);
  return 2;
}

/** Shows the town in a window of its own; starts it first when it does not answer. */
async function open() {
  if (!(await townAnswers())) {
    const code = await start([]);
    if (code !== 0) return code;
    for (const deadline = Date.now() + TOWN_MS; !(await townAnswers());) {
      // a town that is not coming is not waited for: the keeper knows how it stands
      const status = await ask(stateDir(), 'status').catch(() => null);
      const town = status && status.programs.find(program => program.name === 'server');
      if (status && !town) {
        console.error('Смотритель в фоне запущен без городка, поэтому открыть нечего. Остановите его (node keeper.ts stop) и откройте городок снова: тогда запустится всё.');
        return 1;
      }
      if (town && town.state !== 'running') {
        console.error(`Городок не запускается${town.exitCode === null ? '' : ` (код ${codeWords(town.exitCode)})`}: возможно, его порт ${config.port} занят другой программой. Что он написал: ${path.join(status.logs, 'server.log')}`);
        return 1;
      }
      if (Date.now() >= deadline) {
        console.error(`Городок не ответил за ${TOWN_MS / 1000} с по адресу ${townUrl()}. Что с ним: node keeper.ts status`);
        return 1;
      }
      await pause(200);
    }
  }
  let browser;
  try {
    browser = await show(townUrl());
  } catch (err) {
    // (`show` rejects with an Error that names the browser)
    console.error(`Городок работает, но открыть его окно не удалось (${(err as Error).message}). Его адрес: ${townUrl()}`);
    return 1;
  }
  if (!browser) {
    console.error(`Городок работает: ${townUrl()}\nОткройте этот адрес в браузере сами: программы, которая показала бы его отдельным окном (Edge, Chrome), здесь не нашлось.`);
    return 1;
  }
  console.log(`Городок открыт в своём окне (${browser.name}).`);
  return 0;
}

/** Where the emblem of the shortcuts is kept: a file of the keeper's own folder. */
const emblemFile = () => path.join(stateDir(), 'agentograd.ico');

/** @param to what was said after `shortcut`: 'on' or 'off', when it was said rightly */
async function switchShortcuts(to: string|undefined) {
  if (to === 'on') {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.writeFileSync(emblemFile(), icon.ico());
    const made = desktop.enable(desktop.shortcutFor({ node: process.execPath, script: import.meta.filename, cwd: ROOT, icon: emblemFile() }));
    console.log('Ярлыки «Агентоград» готовы: они открывают городок в собственном окне и сами запускают его, если он не запущен.');
    for (const { place, link } of made) console.log(`  ${place}: ${link}`);
    return 0;
  }
  if (to === 'off') {
    const removed = desktop.disable();
    fs.rmSync(emblemFile(), { force: true });
    if (!removed.length) console.log('Ярлыков и не было.');
    for (const { place, link } of removed) console.log(`Ярлык ${place} убран: ${link}`);
    return 0;
  }
  console.error(`После shortcut нужно on или off.\n\n${HELP}`);
  return 2;
}

/**
 * Sets this copy of the program up as a program of the computer: the shortcuts, starting with
 * Windows, running in the background, and the town in its window.
 */
async function install() {
  // The town answers, and it is not this copy's keeper that runs it: another copy of the program is
  // at work here already. Two would take each other's port, shortcuts and place in the Startup folder.
  if ((await townAnswers()) && !(await ask(stateDir(), 'status'))) {
    console.error(`На этом компьютере уже работает Агентоград из другой папки: городок отвечает по адресу ${townUrl()}, а запущен он не отсюда. Сначала остановите его (в его папке: node keeper.ts stop), потом повторите.`);
    return 1;
  }
  await switchShortcuts('on');
  await switchAutostart('on', []);
  // (a computer without a browser that shows the town in a window of its own has been told its address: the program is set up all the same)
  await open();
  return (await ask(stateDir(), 'status')) ? 0 : 1;
}

/** Takes this copy of the program off the computer's hands again: nothing of it runs, starts or is offered any longer. Its folder stays. */
async function uninstall() {
  await stop();
  await switchAutostart('off', []);
  await switchShortcuts('off');
  // What the program put outside its own folder goes with it: the hooks in the settings of Claude
  // Code that started its waiters in every session (they would point at a folder that is to be
  // removed), and the person's rule about the letters those waiters handed over.
  try {
    setLetters(false, placeOf(path.join(ROOT, 'collector.ts')));
  } catch (err) {
    if (!(err instanceof HooksError)) throw err;
    console.error(`Хуки сообщений агентам, если они были включены, остались в настройках Claude Code: ${err.message}`);
  }
  console.log(`Агентоград убран с этого компьютера. Его папку можно удалить: ${ROOT}`);
  return 0;
}

/** Makes the installer, and puts it into the project's dist folder. */
async function pack(flags: string[]) {
  const unknown = flags.filter(flag => flag !== '--with-node');
  if (unknown.length) {
    console.error(`После pack может стоять только --with-node, а не ${unknown.join(' ')}.\n\n${HELP}`);
    return 2;
  }
  const withNode = flags.includes('--with-node');
  const file = path.join(ROOT, 'dist', 'Agentograd-Setup.exe');
  const made = installer.build({ root: ROOT, node: withNode ? process.execPath : null });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, made);
  console.log(`Установщик готов: ${file} (${(made.length / 1024 / 1024).toFixed(1)} МБ).`);
  console.log(withNode
    ? `Node.js ${process.version} едет внутри: на другом компьютере ничего ставить заранее не нужно.`
    : 'Node.js в него не вложен: на другом компьютере он должен быть (версии 22.18 или новее), иначе установщик скажет, где его взять. Вложить: node keeper.ts pack --with-node');
  console.log('Файл не подписан, поэтому Windows на другом компьютере спросит, запускать ли его («Подробнее» → «Выполнить в любом случае»).');
  return 0;
}

/** @returns the code this program ends with; null when it goes on running (the keeper itself, in this window) */
async function main(argv: string[]): Promise<number|null> {
  const [command = 'run', ...rest] = argv;
  try {
    switch (command) {
      case 'run':
        await run(rest);
        return null; // (it goes on running)
      case 'start':
        return await start(rest);
      case 'stop':
        return await stop();
      case 'restart':
        return await restart(rest);
      case 'status':
        return await status();
      case 'autostart':
        return await switchAutostart(rest[0], rest.slice(1));
      case 'open':
        return await open();
      case 'shortcut':
        return await switchShortcuts(rest[0]);
      case 'install':
        return await install();
      case 'uninstall':
        return await uninstall();
      case 'pack':
        return await pack(rest);
      case 'help':
      case '--help':
      case '-h':
        console.log(HELP);
        return 0;
      default:
        console.error(`Нет такой команды: ${command}.\n\n${HELP}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof UnknownProgram) {
      console.error(`${err.message}\n\n${HELP}`);
      return 2;
    }
    if (err instanceof Unsupported) {
      console.error(err.message);
      return 1;
    }
    if (err instanceof Failed) {
      console.error(`С ${command === 'autostart' ? 'автозапуском' : 'ярлыками'} не получилось: ${err.message}.`);
      return 1;
    }
    if (err instanceof installer.CannotBuild) {
      console.error(err.message);
      return 1;
    }
    if (err instanceof NoAnswer) {
      console.error(`Смотритель в фоне есть, но ${err.message}. Попробуйте ещё раз чуть позже.`);
      return 1;
    }
    throw err;
  }
}

main(process.argv.slice(2)).then(code => {
  if (code !== null) process.exitCode = code;
}, err => {
  console.error(err);
  process.exit(1);
});
