/**
 * The parts of the page that are real HTML over the game (the windows of the settings and of the
 * pairing): how one is found in the markup, and how what happens to it is listened for.
 */

/**
 * A part of the page by what its markup calls it (index.html, tg.html). The markup has it: where it
 * does not, that is a mistake of the markup, and is said as one at once — not by whatever would fail
 * on the missing part later.
 * @param root where it is looked for
 * @param selector what the markup calls it, as CSS says it
 * @returns the element, of the kind whoever asks knows it to be (the markup says which: a field, a list, a link)
 */
export function partIn<Part extends Element>(root: ParentNode, selector: string): Part {
  const found = root.querySelector<Part>(selector);
  if (!found) throw new Error(`the page has no ${selector}`);
  return found;
}

/** What happened to an element of the page: it was pressed, or changed. */
export type EventOf<T extends Element> = Event & {target: T};

/**
 * Listens for what happens to an element of the page. What the browser tells of an event says of its
 * target only that it is something events happen to. That it is an element of the page — the one that
 * is listened on or, for a press, one inside it — is what the page itself knows, and is said here, once.
 * @param heard what is done when it happens; whoever listens says what kind of element it happens to
 */
export function listen<T extends Element>(element: Element, type: string, heard: (event: EventOf<T>) => unknown) {
  element.addEventListener(type, heard as EventListener);
}
