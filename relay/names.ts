/**
 * What the bot calls a person's agents. One owner, so that a message about an agent, the button that
 * chooses it, the line of /status about it and the word on what became of a letter to it all say the
 * same name: a person who works in two windows of one project answers the right one only if they can
 * tell which of them a message is about.
 *
 * An agent is called by its project. Where several sessions of a person are in projects of one name
 * (and where no name leaves the computer, every session is «Агент»), each is called by what its sheet
 * has to tell it by:
 *   - the title of the session: it is what the tab of its window says, and so what the person knows
 *     it by. A collector sends it for exactly such sessions (server/redact.ts);
 *   - else its branch;
 *   - and where that still leaves two alike, or there is neither, the beginning of the session's id
 *     as well: as much of it as tells those sessions apart.
 */

/** What an agent is called when its sheet names no project. */
import type { Fact } from '../types/facts.ts';

const NOBODY = 'Агент';
/** A title longer than this is cut where it is a part of a name. */
const TITLE_MAX = 48;
/** The beginning of an id is at least this long. */
const ID_LETTERS = 4;

const baseOf = (fact: {project?: string|null}) => fact.project || NOBODY;
const cut = (title: string) => (title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title);

/**
 * The beginnings of ids that tell them apart: the shortest that does, the same length for all.
 * @returns id -> its beginning
 */
function beginningsOf(ids: string[]): Map<string, string> {
  const longest = Math.max(...ids.map(id => id.length));
  let length = ID_LETTERS;
  while (length < longest && new Set(ids.map(id => id.slice(0, length))).size < ids.length) length++;
  return new Map(ids.map(id => [id, id.slice(0, length)]));
}

/**
 * @param agents the fact sheets of one person: all of them, so that a name is the same
 *        wherever it is said
 * @returns
 *          `of`: what a session is called (a row of the day's report will do: it is found by its id, and
 *          one that is not among the agents is called by its project); `saysTitle`: whether that name
 *          already says the whole title of the session
 */
function namesOf(agents: Fact[]): {of: (fact: {id: string, project?: string|null}) => string, saysTitle: (fact: {id: string}) => boolean} {
  const mains = agents.filter(fact => fact && typeof fact === 'object' && fact.role === 'main');
  const count = new Map<string, number>();
  for (const fact of mains) count.set(baseOf(fact), (count.get(baseOf(fact)) || 0) + 1);

  /** id -> what the session is called before its id is asked to tell */
  const stems = new Map<string, string>();
  /** the namesakes with neither a title nor a branch: their stem says nothing of them */
  const bare = new Set<string>();
  const titled = new Set<string>();
  for (const fact of mains) {
    const base = baseOf(fact);
    // (counted just above: every base of theirs has its count)
    if (count.get(base)! < 2) {
      stems.set(fact.id, base);
      continue;
    }
    const title = typeof fact.title === 'string' ? fact.title.trim() : '';
    const mark = title ? cut(title) : fact.branch || null;
    stems.set(fact.id, mark ? `${base} · ${mark}` : base);
    if (!mark) bare.add(fact.id);
    if (title && title.length <= TITLE_MAX) titled.add(fact.id);
  }

  // The same title twice (a session that was forked keeps its title), the same branch, or nothing to
  // tell by: the id tells, for all the sessions that are alike in the same way.
  const alike = new Map<string, Fact[]>();
  // (every one of them was given its stem just above)
  for (const fact of mains) alike.set(stems.get(fact.id)!, [...(alike.get(stems.get(fact.id)!) || []), fact]);
  const names = new Map<string, string>();
  for (const [stem, facts] of alike) {
    const byId = facts.length > 1 || bare.has(facts[0].id);
    const beginnings = byId ? beginningsOf(facts.map(fact => String(fact.id))) : null;
    // (where the id tells, there are the beginnings to tell by)
    for (const fact of facts) names.set(fact.id, byId ? `${stem} · ${beginnings!.get(String(fact.id))}` : stem);
  }

  return {
    of: fact => names.get(fact.id) || baseOf(fact),
    saysTitle: fact => titled.has(fact.id),
  };
}

export { namesOf };
