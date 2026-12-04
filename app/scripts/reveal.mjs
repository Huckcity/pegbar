/**
 * The studio keeps some controls behind a tab or a menu: the rail's Film, Sound and Library tabs
 * and the Export menu. A closed one stays in the page, hidden, and carries `data-reveal-by` with
 * the test id of the control that opens it.
 *
 * `revealing(page)` makes a Playwright page behave like a person who knows where things are:
 * before it acts on a control, it opens whatever is hiding that control, by clicking the tab or
 * the menu button the way a person would. Nothing is forced and nothing hidden is clicked.
 */

const ACTIONS = [
  "click",
  "dblclick",
  "fill",
  "check",
  "uncheck",
  "setChecked",
  "selectOption",
  "setInputFiles",
  "scrollIntoViewIfNeeded",
  "boundingBox",
  "screenshot",
  "hover",
  "press",
  "focus",
  "tap",
];

const FINDERS = ["getByTestId", "getByLabel", "getByRole", "getByText", "locator"];

/** The outermost closed container around `element`, as the test id of what opens it. */
function closedAround(element) {
  let opener = null;
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.hidden && node.hasAttribute("data-reveal-by")) {
      opener = node.getAttribute("data-reveal-by");
    }
  }
  return opener;
}

async function reveal(locator, open) {
  // A control can sit in a menu inside a tab; open from the outside in.
  for (let depth = 0; depth < 4; depth += 1) {
    if ((await locator.count()) === 0) return;
    const opener = await locator.first().evaluate(closedAround);
    if (!opener) return;
    await open(opener);
  }
}

/**
 * Patch `page` in place so every locator it hands out opens what hides its control before acting.
 * Returns the same page.
 */
export function revealing(page) {
  if (page.__revealing) return page;
  page.__revealing = true;
  const plain = page.locator.bind(page);
  const open = (testId) => plain(`[data-testid="${testId}"]`).click();
  const wrap = (locator) => {
    for (const name of ACTIONS) {
      const original = locator[name].bind(locator);
      locator[name] = async (...args) => {
        await reveal(locator, open);
        return original(...args);
      };
    }
    return locator;
  };
  for (const finder of FINDERS) {
    const original = page[finder].bind(page);
    page[finder] = (...args) => wrap(original(...args));
  }
  return page;
}
