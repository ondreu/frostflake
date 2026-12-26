// Ways around the phone layout shared by the browser checks: four screens are
// in the dock, the others are tiles on Home, and menus are bottom sheets.

const dock = (page) => page.locator("nav.phone-dock");

/** Leaves a note, a panel or a sheet for the lists, where the dock is. */
export async function toDock(page) {
  // Before the shell is drawn a step back would leave the app.
  await page.locator(".phone-shell[data-view]").waitFor();
  for (let step = 0; step < 6 && !(await dock(page).isVisible()); step += 1) {
    await page.goBack();
    await page.waitForTimeout(200);
  }
  await dock(page).waitFor();
}

/** Opens a top-level screen by name, from the dock or from Home's tiles. */
export async function openScreen(page, name) {
  await toDock(page);
  const wanted = new RegExp(`^${name}`);
  const button = dock(page).getByRole("button", { name: wanted });
  if (!(await button.count())) await dock(page).getByRole("button", { name: "Home", exact: true }).click();
  // The dock says "Explorer" until the types are read, and "Objects" from then on.
  await button.or(page.locator(".phone-tiles").getByRole("button", { name: wanted })).first().click();
}

/** Opens Home's menu and chooses an entry. */
export async function homeMenu(page, name) {
  await openScreen(page, "Home");
  await page.locator(".phone-tab").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name }).click();
}

export const openPhoneSettings = (page) => homeMenu(page, "Settings");

/** Shows Hearth or Quick access as the phone's home page. */
export async function choosePhoneHome(page, name) {
  await homeMenu(page, "Home page");
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await page.locator(name === "Hearth" ? ".phone-tab .hearth" : ".phone-quick").waitFor();
  // The closed sheets still take their history entry back; a reload in between would be aborted.
  await page.waitForTimeout(300);
}

/** Opens the dock's add button on the list of everything it can create (capture shows two of them; "All" the rest). */
export async function openCreate(page) {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const all = page.getByRole("button", { name: "All", exact: true });
  const menu = page.getByRole("menu", { name: "Create" });
  await all.or(menu).first().waitFor();
  if (await all.count()) await all.click();
  await menu.waitFor();
  return menu;
}
