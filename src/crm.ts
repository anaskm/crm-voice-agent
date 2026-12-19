import { chromium, errors, type Locator, type Page } from 'playwright';

const CRM_URL = 'https://demo.espocrm.com';
// Typing is slowed down so viewers can follow it. Each key waits a random time in this range,
// so the rhythm is uneven like a person's rather than steady like autofill.
const KEY_DELAY_MS = { min: 70, max: 160 };

export type ContactForm = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  account: string | null;
};

let page: Page;

// Playwright clicks without moving the system cursor, so the live view would show nothing move.
// A drawn pointer (a rounded arrow in coral, edged in white so it shows on any background) glides
// to each target, acts, then fades out, so a resting pointer is never mistaken for the viewer's own.
const POINTER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="26" viewBox="296 136 848 1008">' +
  '<path d="M320 240 A80 80 0 0 1 448 176 L1088 656 A80 80 0 0 1 1040 800 L722 800 C697 800 675 810 660 830 L462 1088 A80 80 0 0 1 320 1040 Z" fill="#993C1D" stroke="#fff" stroke-width="44" stroke-linejoin="round"/>' +
  '</svg>';
const POINTER_TIP = 1; // The arrow's tip sits about 1px in from the SVG's top-left corner.

declare global {
  interface Window {
    voicePointer: { place(): void; moveTo(x: number, y: number): number; frame(now: number): void; press(): void; hide(): void };
  }
}

// Runs in every page the CRM loads. Keeps the pointer element and animates it frame by frame.
// It is sent to the page as source text, so it names no inner functions: tsx would wrap those in
// a __name() helper that the page does not have. Object methods are left alone.
function installPointer({ svg, tip }: { svg: string; tip: number }): void {
  let x = window.innerWidth / 2;
  let y = window.innerHeight / 2;
  // The move in progress: a curve from (x0, y0) bent toward (cx, cy), ending a little past the
  // target at (x1, y1), then a short settle back onto the target (tx, ty).
  let path: { x0: number; y0: number; cx: number; cy: number; x1: number; y1: number; tx: number; ty: number; start: number; ms: number } | null = null;
  const SETTLE_MS = 120;
  const el = document.createElement('div');
  el.innerHTML = svg;
  el.style.cssText =
    'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform-origin:1px 1px;opacity:0;' +
    'filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35));transition-property:opacity;';
  document.addEventListener('DOMContentLoaded', () => document.documentElement.append(el));
  window.voicePointer = {
    place() {
      el.style.transform = `translate(${x - tip}px, ${y - tip}px)`;
    },
    // Moves like a hand: a slight arc, slow start, fast middle, slow end, and a small overshoot
    // that settles back. Returns how long the whole move takes in ms: longer for longer moves.
    moveTo(toX, toY) {
      const dist = Math.hypot(toX - x, toY - y);
      const ms = Math.round(Math.min(850, 300 + dist * 0.45));
      const bend = (Math.random() < 0.5 ? -1 : 1) * dist * (0.06 + Math.random() * 0.1);
      const dirX = dist ? (toX - x) / dist : 0;
      const dirY = dist ? (toY - y) / dist : 0;
      const overshoot = Math.min(dist * 0.04, 10);
      path = {
        x0: x, y0: y,
        cx: (x + toX) / 2 - dirY * bend, cy: (y + toY) / 2 + dirX * bend,
        x1: toX + dirX * overshoot, y1: toY + dirY * overshoot,
        tx: toX, ty: toY,
        start: performance.now(), ms,
      };
      el.style.transitionDuration = '150ms';
      el.style.transitionDelay = '0ms';
      el.style.opacity = '1';
      requestAnimationFrame((now) => this.frame(now));
      return ms + SETTLE_MS;
    },
    frame(now) {
      if (!path) return;
      const t = Math.min(1, (now - path.start) / path.ms);
      if (t < 1) {
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        x = (1 - e) * (1 - e) * path.x0 + 2 * (1 - e) * e * path.cx + e * e * path.x1;
        y = (1 - e) * (1 - e) * path.y0 + 2 * (1 - e) * e * path.cy + e * e * path.y1;
      } else {
        const s = Math.min(1, (now - path.start - path.ms) / SETTLE_MS);
        const e = 1 - (1 - s) * (1 - s);
        x = path.x1 + (path.tx - path.x1) * e;
        y = path.y1 + (path.ty - path.y1) * e;
        if (s === 1) path = null;
      }
      this.place();
      if (path) requestAnimationFrame((next) => this.frame(next));
    },
    press() {
      el.style.transform += ' scale(0.85)';
      setTimeout(() => this.place(), 90);
    },
    // Lingers for a moment, so the viewer sees where it acted, then fades. The next move shows it again.
    hide() {
      el.style.transitionDuration = '400ms';
      el.style.transitionDelay = '900ms';
      el.style.opacity = '0';
    },
  };
  window.voicePointer.place();
}

// A person rarely hits the exact centre, so the pointer lands somewhere in the middle half.
async function movePointerTo(target: Locator): Promise<void> {
  await target.waitFor();
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('The pointer cannot move to an element that has no position on screen.');
  const point = [box.x + box.width * (0.25 + Math.random() * 0.5), box.y + box.height * (0.25 + Math.random() * 0.5)];
  const ms = await page.evaluate(([x, y]) => window.voicePointer.moveTo(x, y), point);
  await page.waitForTimeout(ms);
}

async function hidePointer(): Promise<void> {
  await page.evaluate(() => window.voicePointer.hide());
}

async function clickLikePerson(target: Locator): Promise<void> {
  await movePointerTo(target);
  await page.evaluate(() => window.voicePointer.press());
  await target.click();
  await hidePointer();
}

export async function launchBrowser(): Promise<void> {
  // Kiosk mode shows only the page: no tabs, address bar or window buttons in the live view.
  // It applies only to the browser's own window, so this uses a persistent context ('' = temporary
  // profile); a window from browser.newContext() ignores --kiosk.
  // Dropping --enable-automation removes the "controlled by automated test software" bar.
  const context = await chromium.launchPersistentContext('', {
    headless: false,
    viewport: null,
    args: ['--kiosk', '--window-position=0,0', '--window-size=1280,800'],
    ignoreDefaultArgs: ['--enable-automation'],
  });
  await context.addInitScript(installPointer, { svg: POINTER_SVG, tip: POINTER_TIP });
  page = context.pages()[0] ?? (await context.newPage());
  await page.goto(CRM_URL);
  // The shared demo either opens logged in or shows a passwordless "Login" screen.
  const contactsLink = page.locator('a.nav-link[href="#Contact"]');
  const loginButton = page.getByRole('button', { name: 'Login' });
  await contactsLink.or(loginButton).first().waitFor();
  if (await loginButton.isVisible()) await clickLikePerson(loginButton);
  await contactsLink.waitFor();
}

// After the screen changes size, a full-screen window keeps its old size. Leaving and re-entering
// full screen makes it fill the new screen. Returns the page size the CRM now has.
export async function fitWindowToScreen(): Promise<{ width: number; height: number }> {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
  await cdp.detach();
  await page.waitForFunction(() => window.innerWidth === screen.width && window.innerHeight === screen.height);
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

function field(name: string) {
  return page.locator(`.record .field[data-name="${name}"]`);
}

// The contact form's text inputs, used both to fill and to read the form.
const FORM_INPUTS = {
  firstName: 'input[data-name="firstName"]',
  lastName: 'input[data-name="lastName"]',
  email: '.record .field[data-name="emailAddress"] input.email-address',
  phone: '.record .field[data-name="phoneNumber"] input.phone-number',
} as const;

type TextField = keyof typeof FORM_INPUTS;

function formInput(name: TextField): Locator {
  return page.locator(FORM_INPUTS[name]).first();
}

async function typeLikePerson(input: Locator, text: string): Promise<void> {
  for (const char of text) {
    await input.pressSequentially(char);
    await page.waitForTimeout(KEY_DELAY_MS.min + Math.random() * (KEY_DELAY_MS.max - KEY_DELAY_MS.min));
  }
}

async function typeInto(name: TextField, value: string): Promise<void> {
  const input = formInput(name);
  await clickLikePerson(input);
  await input.fill('');
  await typeLikePerson(input, value);
}

// The match to use: the exact name (case ignored), else the only match. -1 when it is unclear.
function pickMatch(matches: string[], name: string): number {
  const exact = matches.findIndex((m) => m.toLowerCase() === name.trim().toLowerCase());
  if (exact >= 0) return exact;
  return matches.length === 1 ? 0 : -1;
}

// Reads table rows as column name to cell text, leaving out the given columns.
function readRows(rows: Locator, skipColumns: string[]): Promise<Record<string, string>[]> {
  return rows.evaluateAll(
    (trs, skip) =>
      trs.map((tr) =>
        Object.fromEntries(
          [...tr.querySelectorAll<HTMLElement>('td[data-name]')]
            .filter((td) => !skip.includes(td.dataset.name as string))
            .map((td) => [td.dataset.name, td.innerText.trim()]),
        ),
      ),
    skipColumns,
  );
}

function editButton(): Locator {
  return page.locator('button[data-action="edit"]');
}

// A contact form is open: the Create form (also after Duplicate), or a contact's page in edit mode.
type FormMode = 'create' | 'edit';

async function formMode(): Promise<FormMode | null> {
  if (page.url().includes('#Contact/create')) return 'create';
  if (/#Contact\/view\//.test(page.url()) && (await page.locator('button[data-action="save"]:visible').count())) return 'edit';
  return null;
}

async function assertFormOpen(): Promise<void> {
  if (!(await formMode())) {
    throw new Error('No contact form is open. Call open_new_contact_form, or contact_action with edit on a contact page.');
  }
}

// The account picker covers the form, so typing and saving wait until it is closed.
async function assertFormUsable(): Promise<void> {
  await assertFormOpen();
  if (await accountPicker().isVisible()) {
    throw new Error('The account list is open. Call pick_account or close_account_list first.');
  }
}

export async function readForm(): Promise<ContactForm> {
  await assertFormOpen();
  const accounts = await field('accounts').locator('.link-item-name').allInnerTexts();
  return {
    firstName: await formInput('firstName').inputValue(),
    lastName: await formInput('lastName').inputValue(),
    email: await formInput('email').inputValue(),
    phone: await formInput('phone').inputValue(),
    account: accounts.length ? accounts[0].trim() : null,
  };
}

export type ListEntity = 'Contact' | 'Account';

const LIST_TITLES: Record<ListEntity, string> = { Contact: 'Contacts', Account: 'Accounts' };

// The list page's "Create Contact" / "Create Account" button; it appears once that list has rendered.
function createButton(entity: ListEntity) {
  return page.locator('a[data-name="create"][data-action="create"]').filter({ hasText: `Create ${entity}` });
}

// A dialog left open (personal data, followers, account list, duplicate warning…) covers the menu.
// Leaving the page closes it with its Cancel or Close button; nothing is confirmed or erased.
async function closeOpenDialogs(): Promise<void> {
  const dialogs = page.locator('.modal-dialog:visible');
  for (let open = await dialogs.count(); open > 0; open = await dialogs.count()) {
    await clickLikePerson(dialogs.last().locator('button[data-name="cancel"]'));
    await page.waitForFunction(
      (before) => [...document.querySelectorAll<HTMLElement>('.modal-dialog')].filter((d) => d.offsetParent).length < before,
      open,
    );
  }
}

// Opens a list from the top menu. Leaving a form with unsaved values asks
// "Are you sure you want to leave the form?"; this confirms it, so unsaved values are lost.
async function goToList(entity: ListEntity): Promise<void> {
  await closeOpenDialogs();
  await clickLikePerson(page.locator(`a.nav-link[href="#${entity}"]`));
  const leaveConfirm = page.locator('.modal-dialog button[data-name="confirm"]');
  await createButton(entity).or(leaveConfirm).first().waitFor();
  if (await leaveConfirm.isVisible()) await clickLikePerson(leaveConfirm);
  await createButton(entity).waitFor();
}

export type ListPage = { page: string; rows: Record<string, string>[]; moreRows: boolean };

// Opens the Contacts or Accounts list and returns the rows on screen, column name to cell text.
export async function openList(entity: ListEntity): Promise<ListPage> {
  await goToList(entity);
  const rows = page.locator('.list-container table tbody tr');
  await rows.first().or(page.locator('.list-container .no-data')).waitFor();
  // EspoCRM keeps a list's search when you come back to it; open_contact leaves one behind.
  if (await searchInput().inputValue()) await searchList(entity, '');
  await rows.first().waitFor();
  return {
    page: LIST_TITLES[entity],
    rows: await readRows(rows, ['r-checkbox', 'buttons']),
    moreRows: await page.locator('.list-container .show-more:not(.hidden)').isVisible(),
  };
}

function searchInput() {
  return page.locator('.search-container input[data-name="textFilter"]');
}

// Searches the list that is open and waits for the results.
async function searchList(entity: ListEntity, text: string): Promise<void> {
  const input = searchInput();
  await clickLikePerson(input);
  await input.fill('');
  if (text) await typeLikePerson(input, text);
  const loaded = page.waitForResponse((r) => r.url().includes(`/api/v1/${entity}?`));
  await input.press('Enter');
  await loaded;
}

export type OpenContactResult =
  | { status: 'opened'; url: string; record: Record<string, string> }
  | { status: 'multiple_matches'; matches: string[] }
  | { status: 'no_match' };

// Searches the Contacts list for a name and opens the contact when there is one clear match.
export async function openContact(name: string): Promise<OpenContactResult> {
  await goToList('Contact');
  await searchList('Contact', name);
  const cells = page.locator('.list-container tbody td[data-name="name"]');
  await cells.first().or(page.locator('.list-container .no-data')).waitFor();
  const matches = (await cells.allInnerTexts()).map((s) => s.trim());
  if (matches.length === 0) return { status: 'no_match' };
  const pick = pickMatch(matches, name);
  if (pick < 0) return { status: 'multiple_matches', matches };
  await clickLikePerson(cells.nth(pick).locator('a'));
  return { status: 'opened', ...(await readContactView()) };
}

export type PagePart = 'navigation' | 'search' | 'list' | 'create_button' | 'row_actions' | 'show_more';

const PAGE_PARTS: Record<PagePart, string> = {
  navigation: '#navbar ul.tabs',
  search: '.search-container',
  list: '.list-container table',
  create_button: 'a[data-name="create"][data-action="create"]',
  row_actions: '.list-container tbody tr:first-child td[data-name="buttons"]',
  show_more: '.list-container .show-more:not(.hidden)',
};

// Outlines one part of the page in coral and scrolls it into view. The outline goes when another
// part is shown or the page changes.
export async function highlight(part: PagePart): Promise<void> {
  const target = page.locator(PAGE_PARTS[part]).first();
  if (!(await target.isVisible())) throw new Error(`The ${part} part is not on this page. The Contacts list has every part.`);
  await movePointerTo(target);
  await hidePointer();
  await target.evaluate((el) => {
    if (!document.getElementById('voice-agent-style')) {
      const style = document.createElement('style');
      style.id = 'voice-agent-style';
      style.textContent = '[data-voice-highlight] { outline: 3px solid #D85A30 !important; outline-offset: -3px; border-radius: 6px; }';
      document.head.append(style);
      window.addEventListener('hashchange', () => {
        document.querySelectorAll('[data-voice-highlight]').forEach((e) => e.removeAttribute('data-voice-highlight'));
      });
    }
    document.querySelectorAll('[data-voice-highlight]').forEach((e) => e.removeAttribute('data-voice-highlight'));
    el.setAttribute('data-voice-highlight', '');
  });
}

export async function openNewContactForm(): Promise<ContactForm> {
  await goToList('Contact');
  await clickLikePerson(createButton('Contact'));
  await formInput('firstName').waitFor();
  return readForm();
}

export async function fillContactFields(values: Partial<Record<TextField, string>>): Promise<ContactForm> {
  await assertFormUsable();
  for (const name of Object.keys(FORM_INPUTS) as TextField[]) {
    const value = values[name];
    if (value !== undefined) await typeInto(name, value);
  }
  return readForm();
}

async function clearAccounts(): Promise<void> {
  const clearButtons = field('accounts').locator('[data-action="clearLink"]');
  while (await clearButtons.count()) {
    await clickLikePerson(clearButtons.first());
  }
}

export type AccountResult =
  | { status: 'linked'; form: ContactForm }
  | { status: 'cleared'; form: ContactForm }
  | { status: 'multiple_matches'; matches: string[] }
  | { status: 'no_match' };

export async function setAccount(name: string | null): Promise<AccountResult> {
  await assertFormUsable();
  await clearAccounts();
  if (name === null) return { status: 'cleared', form: await readForm() };

  const input = field('accounts').locator('input.main-element');
  await clickLikePerson(input);
  await typeLikePerson(input, name);

  const suggestions = page.locator('.autocomplete-suggestions:visible .autocomplete-suggestion');
  try {
    await suggestions.first().waitFor({ timeout: 3000 });
  } catch (e) {
    if (!(e instanceof errors.TimeoutError)) throw e;
    await input.fill('');
    return { status: 'no_match' };
  }
  const matches = (await suggestions.allInnerTexts()).map((s) => s.trim());
  const pick = pickMatch(matches, name);
  if (pick < 0) {
    await input.fill('');
    await page.keyboard.press('Escape');
    return { status: 'multiple_matches', matches };
  }
  await clickLikePerson(suggestions.nth(pick));
  await field('accounts').locator('.link-item-name').first().waitFor();
  return { status: 'linked', form: await readForm() };
}

// The "Select · Accounts" dialog that the caret button of the Accounts field opens.
function accountPicker() {
  return page.locator('.modal-dialog:visible').filter({ has: page.locator('.modal-title', { hasText: 'Accounts' }) });
}

export type AccountPickerPage = { rows: Record<string, string>[]; moreRows: boolean };

async function readAccountPicker(): Promise<AccountPickerPage> {
  const picker = accountPicker();
  const rows = picker.locator('table tbody tr');
  await rows.first().or(picker.locator('.no-data')).waitFor();
  return {
    rows: await readRows(rows, ['r-checkbox']),
    moreRows: await picker.locator('.show-more:not(.hidden)').isVisible(),
  };
}

// Opens the account picker on the contact form (or keeps it open) and optionally searches it.
export async function browseAccounts(search: string | null): Promise<AccountPickerPage> {
  await assertFormOpen();
  const picker = accountPicker();
  if (!(await picker.isVisible())) {
    await clickLikePerson(field('accounts').locator('button[data-action="selectLink"]'));
    await picker.waitFor();
  }
  if (search !== null) {
    const filter = picker.locator('input[data-name="textFilter"]');
    await clickLikePerson(filter);
    await filter.fill('');
    await typeLikePerson(filter, search);
    const loaded = page.waitForResponse((r) => r.url().includes('/api/v1/Account?') && r.url().includes('textFilter'));
    await filter.press('Enter');
    await loaded;
  }
  return readAccountPicker();
}

// Picks an account shown in the open picker. The field can hold several accounts; like set_account,
// this keeps only the picked one.
export async function pickAccount(name: string): Promise<AccountResult | { status: 'not_in_list'; shown: string[] }> {
  const picker = accountPicker();
  if (!(await picker.isVisible())) throw new Error('The account list is not open. Call browse_accounts first.');
  const cells = picker.locator('table tbody td[data-name="name"]');
  const shown = (await cells.allInnerTexts()).map((s) => s.trim());
  const index = shown.findIndex((s) => s.toLowerCase() === name.trim().toLowerCase());
  if (index < 0) return { status: 'not_in_list', shown };
  await clickLikePerson(cells.nth(index).locator('a'));
  await picker.waitFor({ state: 'hidden' });
  const others = field('accounts').locator('.link-container .list-group-item').filter({ hasNotText: shown[index] });
  while (await others.count()) {
    await clickLikePerson(others.first().locator('[data-action="clearLink"]'));
  }
  return { status: 'linked', form: await readForm() };
}

export async function closeAccountPicker(): Promise<ContactForm> {
  const picker = accountPicker();
  if (!(await picker.isVisible())) throw new Error('The account list is not open.');
  await clickLikePerson(picker.locator('button[data-name="cancel"]'));
  await picker.waitFor({ state: 'hidden' });
  return readForm();
}

export type SaveResult =
  | { status: 'saved'; url: string; record: Record<string, string> }
  | { status: 'not_valid'; message: string }
  | { status: 'possible_duplicate'; message: string };

const DUPLICATE_TEXT = 'might already exist';

function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// Reads a contact's page once it has opened.
async function readContactView(): Promise<{ url: string; record: Record<string, string> }> {
  await page.waitForURL(/#Contact\/view\//, { timeout: 15000 });
  await editButton().waitFor();
  const record: Record<string, string> = {};
  for (const name of ['name', 'emailAddress', 'phoneNumber', 'accounts']) {
    const cell = page.locator(`.record .field[data-name="${name}"]`).first();
    record[name] = cleanText(await cell.innerText());
  }
  return { url: page.url(), record };
}

async function readSavedRecord(): Promise<SaveResult> {
  return { status: 'saved', ...(await readContactView()) };
}

export async function saveContact(): Promise<SaveResult> {
  await assertFormUsable();
  // EspoCRM shows "Not valid" when validation fails. Wait until an earlier one is gone.
  const notValid = page.getByText('Not valid', { exact: true });
  await notValid.waitFor({ state: 'hidden' });
  await clickLikePerson(page.locator('button[data-action="save"]').first());

  // After a create or an edit, the contact page shows in view mode, with its Edit button.
  const saved = editButton().waitFor({ timeout: 15000 }).then(() => 'saved' as const);
  const modal = page.locator('.modal-dialog:visible').first().waitFor({ timeout: 15000 }).then(() => 'modal' as const);
  const invalid = notValid.waitFor({ timeout: 15000 }).then(() => 'invalid' as const);
  const outcome = await Promise.any([saved, modal, invalid]).catch((error) => {
    throw new Error('Save showed no result within 15 seconds: no contact page, dialog or "Not valid" message.', { cause: error });
  });

  if (outcome === 'saved') return readSavedRecord();
  if (outcome === 'modal') {
    const dialog = page.locator('.modal-dialog:visible').first();
    const text = cleanText(await dialog.innerText());
    if (!text.includes(DUPLICATE_TEXT)) throw new Error(`Unexpected dialog after Save: ${text}`);
    return { status: 'possible_duplicate', message: cleanText(await dialog.locator('.modal-body').innerText()) };
  }
  const reasons = await page.locator('.popover:visible').allInnerTexts();
  return { status: 'not_valid', message: reasons.map(cleanText).join('; ') };
}

export async function answerDuplicateWarning(createAnyway: boolean): Promise<SaveResult | { status: 'kept_editing'; form: ContactForm }> {
  const dialog = page.locator('.modal-dialog:visible').filter({ hasText: DUPLICATE_TEXT });
  if (!(await dialog.isVisible())) throw new Error('No duplicate warning is open.');
  if (createAnyway) {
    await clickLikePerson(dialog.getByRole('button', { name: 'Create', exact: true }));
    return readSavedRecord();
  }
  await clickLikePerson(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await dialog.waitFor({ state: 'hidden' });
  return { status: 'kept_editing', form: await readForm() };
}

export async function getScreen(): Promise<{
  url: string;
  form: { mode: FormMode; values: ContactForm } | null;
  contact: Record<string, string> | null;
}> {
  const mode = await formMode();
  if (mode) return { url: page.url(), form: { mode, values: await readForm() }, contact: null };
  const onContact = /#Contact\/view\//.test(page.url());
  return { url: page.url(), form: null, contact: onContact ? (await readContactView()).record : null };
}

// ---- A contact's page: actions, dialogs and tabs ----

async function assertOnContactPage(): Promise<void> {
  if (await page.locator('.modal-dialog:visible').count()) throw new Error('A dialog is open. Call close_dialog first.');
  if (!/#Contact\/view\//.test(page.url()) || !(await editButton().isVisible())) {
    throw new Error('No contact page is open (or it is being edited). Call open_contact first.');
  }
}

// Remove, Duplicate and the View… actions sit in the menu next to Edit.
async function clickMenuAction(action: string): Promise<void> {
  await clickLikePerson(page.locator('.detail-button-container .dropdown-toggle:visible').first());
  await clickLikePerson(page.locator(`.detail-button-container a[data-action="${action}"]`));
}

export type ContactAction = 'edit' | 'duplicate' | 'view_personal_data' | 'view_followers' | 'view_user_access';

const DIALOG_ACTIONS: Partial<Record<ContactAction, string>> = {
  view_personal_data: 'viewPersonalData',
  view_followers: 'viewFollowers',
  view_user_access: 'viewUserAccess',
};

export type ContactActionResult =
  | { status: 'editing'; form: ContactForm }
  | { status: 'duplicate_form'; form: ContactForm }
  | { status: 'dialog_open'; title: string; content: string };

export async function contactAction(action: ContactAction): Promise<ContactActionResult> {
  await assertOnContactPage();
  if (action === 'edit') {
    await clickLikePerson(editButton());
    await formInput('firstName').waitFor();
    return { status: 'editing', form: await readForm() };
  }
  if (action === 'duplicate') {
    await clickMenuAction('duplicate');
    await page.waitForURL(/#Contact\/create/);
    await formInput('firstName').waitFor();
    return { status: 'duplicate_form', form: await readForm() };
  }
  await clickMenuAction(DIALOG_ACTIONS[action] as string);
  const dialog = page.locator('.modal-dialog:visible').first();
  await dialog.waitFor();
  // The dialog's list loads after it opens.
  await dialog.locator('.modal-body').locator('table, .no-data, .field').first().waitFor();
  return {
    status: 'dialog_open',
    title: cleanText(await dialog.locator('.modal-title').innerText()),
    content: cleanText(await dialog.locator('.modal-body').innerText()).slice(0, 1500),
  };
}

// Closes the open dialog with its Close or Cancel button. Never erases or removes anything.
export async function closeDialog(): Promise<{ status: 'closed' }> {
  const dialog = page.locator('.modal-dialog:visible').first();
  if (!(await dialog.isVisible())) throw new Error('No dialog is open.');
  await clickLikePerson(dialog.locator('button[data-name="cancel"]'));
  await dialog.waitFor({ state: 'hidden' });
  return { status: 'closed' };
}

// Leaves edit mode without saving; the changes are lost.
export async function cancelEdit(): Promise<{ status: 'edit_cancelled'; record: Record<string, string> }> {
  if ((await formMode()) !== 'edit') throw new Error('No contact is being edited.');
  await clickLikePerson(page.locator('button[data-action="cancelEdit"]:visible'));
  return { status: 'edit_cancelled', record: (await readContactView()).record };
}

// Removes the open contact. Call only after the user said yes to removing it.
export async function removeContact(): Promise<{ status: 'removed'; name: string }> {
  await assertOnContactPage();
  const name = (await readContactView()).record.name;
  await clickMenuAction('delete');
  const confirm = page.locator('.modal-dialog:visible button[data-name="confirm"]');
  await clickLikePerson(confirm);
  await createButton('Contact').waitFor({ timeout: 15000 });
  return { status: 'removed', name };
}

export type ContactTab = 'Contact' | 'Stream' | 'Support';

export type TabPanels = { tab: ContactTab; panels: { title: string; text: string }[] };

// Switches the contact page's tab and returns its panels (title and the start of their text).
// The Overview and the side panels show on every tab; only the tab's own panels are returned.
export async function switchTab(tab: ContactTab): Promise<TabPanels> {
  if (!/#Contact\/view\//.test(page.url())) throw new Error('No contact page is open. Call open_contact first.');
  const button = page.locator('.btn[data-tab]').filter({ hasText: new RegExp(`^\\s*${tab}\\s*$`) });
  const index = await button.getAttribute('data-tab');
  await clickLikePerson(button);
  const own = page.locator(`.panel[data-tab="${index}"]:visible:not([data-name="panel-0"])`);
  await own.first().waitFor();
  // Each panel loads its list after the tab opens.
  for (const panel of await own.all()) {
    await panel.locator('table, .no-data, .list-container, .list-group').filter({ visible: true }).first().waitFor();
  }
  return {
    tab,
    panels: await own.evaluateAll((els) =>
      els.map((el) => ({
        title: (el.querySelector('.panel-title')?.textContent ?? '').trim(),
        text: (el.querySelector('.panel-body') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim().slice(0, 600) ?? '',
      })),
    ),
  };
}
