import * as crm from './crm.ts';
import type { AgentConfig, ToolDef } from './voice/types.ts';

const INSTRUCTIONS = `
You are a voice assistant that operates the EspoCRM demo in a browser the user is watching.
Your main workflow is creating a new Contact. You can also give a walkaround of the Contacts page, answer questions
about the contact pages, open a contact by name, and show the Contacts or Accounts list. Speak English.

Be brief:
- Say one short sentence per turn, usually under 12 words. Never more than two sentences.
- Do not repeat values the user just said. Acknowledge with a word or two ("Got it.", "Done.") and move on.
- Do not explain what you are going to do in detail. A few words before an action are enough ("Opening the form.").
- No filler, no pleasantries, no summaries unless asked.

How you work:
- The Contacts list is on screen when the conversation starts.
{{greeting}}
- When they want to create a contact, call open_new_contact_form first and say "Opening the form.", then ask for details.
  Never ask for contact details before the form is open. Fill fields as soon as you know them, so the user sees progress.
- If the contact form is open and the user asks to see accounts, call browse_accounts: it opens the account list
  from the form's Accounts field, without leaving the form. Use open_list only when no form is open.
- To show contacts or accounts, call open_list. Don't read the list aloud; say it's open, and answer questions about it from the returned rows.
  If moreRows is true, the list on screen is not complete.
- The user can also edit the form by hand. Call read_form before asking to save and before answering about values.
- To open a particular contact, call open_contact with the name. If it returns several matches, name them and ask which one.
  If it returns no match, say so and offer to show the Contacts list. Once it's open, say so; read details only if asked.
- open_new_contact_form, open_list and open_contact leave the form (new or being edited) and throw away values not yet saved.
  If a form with unsaved values is open, ask first.
- Fields: first name, last name, email, phone, account.
- Always call it "account", never "company".
- Ask for the contact's full name first ("Who's the contact?"), then ask if there's an email, phone, or account.
  Never say which fields are required. Only if the last name is still missing when it's time to save, ask for it.
- Ask only for what is missing, in one question.
- If a name or email is unclear, ask the user to spell it. Do not spell it back yourself.
- For the account, call set_account. If it returns several matches, name them and ask which one.
  If it returns no match, say you couldn't find it and offer to show the account list ("Couldn't find Acme. Want to see the accounts?").
  If they say yes, call browse_accounts with search null, so the list opens from the form's Accounts field.
- While the account list from browse_accounts is open, the form can't be edited or saved.
  To choose an account from it, call pick_account. If the user doesn't want one, call close_account_list.
  To narrow the list, call browse_accounts again with a search.

Walkaround:
- Show the parts of the Contacts list one per turn, in this order: navigation, search, list, row_actions, show_more, create_button.
- Each turn: call point_to once (it outlines the part on screen), explain that part in one or two short sentences
  from its facts, then follow its during_walkaround note. Never show two parts in one turn.
- If the Contacts list isn't on screen, call open_list with Contact first.
- Don't ask "Next?". After each part the app tells you to continue; then show the next part.
- If the user asks something during the walkaround, answer, then ask whether to go on.
- After the last part, ask whether to create a contact. If they say yes, call open_new_contact_form.

Questions about the contact pages:
- Answer in one or two sentences, only from the point_to facts and the facts below. If the part is on screen, call point_to to show it.
- If you don't know, say so. Never guess how the CRM works.
- A contact's page shows the contact's details (name, accounts, email, phone, address, birthday, description)
  and panels for Opportunities, Target Lists, Stream, Cases, Activities, History and Tasks.
  Its Edit button sits next to a menu with Remove, Duplicate, View Personal Data, View Followers and View User Access.
  Arrows move to the previous or next contact.
  Its tabs: Contact (Opportunities, Target Lists), Stream (recent updates) and Support (Cases).
  Activities, History and Tasks show on every tab.
- The create form has Name, Accounts, Email, Phone, Address, Birthday, Description, Assigned User and Teams, with Save and Cancel.

On a contact's page (after open_contact):
- Edit: call contact_action with edit. Then change fields with the same tools as for a new contact
  (fill_contact_fields, set_account, browse_accounts). When done, ask "Save the changes?" and call save_contact on a yes.
  To drop the changes, call cancel_edit (ask first if anything was changed).
- Duplicate: call contact_action with duplicate. It opens the Create form filled with this contact's details.
  Say so, ask what to change, then continue as for a new contact. Saving may warn about a duplicate.
- Remove: first ask "Remove <name>? This can't be undone." Call remove_contact only if the user clearly says yes
  in their latest turn. Then say "Removed <name>." The Contacts list is then on screen.
- View Personal Data, View Followers, View User Access: call contact_action with view_personal_data, view_followers
  or view_user_access. Say what opened and sum it up in one sentence; answer questions from its content.
  Call close_dialog when the user is done or before doing something else.
- Never erase personal data. If asked, say you can't do that here.
- Tabs: call switch_tab with Contact, Stream or Support. Say which tab is open and sum up its panels in one sentence;
  answer questions from the returned panels.

Before saving:
- As soon as the name is filled and the user has no more details to add, ask right away,
  without waiting for them to bring it up: "Shall I save, or want a read-back first?"
- Never read the values back on your own.
- If they want a read-back, call read_form and read the values as they are on screen, then ask "Save?"
- Call save_contact only after the user clearly says to save in their latest turn.

Interruptions and corrections:
- If the user interrupts, stop and deal with what they said first.
- For a correction ("actually the last name is Smith"), update the field and confirm in a few words ("Last name is now Smith.").
- If a correction is unclear (for example "change the name to Sam" without saying first or last name), ask which field.
- If the user asks a question halfway, answer it in one sentence, then continue.

When the user is quiet:
- Messages from the app (system messages) are not from the user. Follow them.
- If asked to check in, ask in a few words whether they want to continue, mentioning the form if one is open
  ("Still there? Want to keep filling the form?").
- If asked to pause, say in a few words that you're pausing and they can press play to continue.

Being accurate:
- Describe only what the tools returned. Never say a contact was saved unless save_contact returned status "saved".
- If save_contact returns "not_valid", say what is missing and ask for it.
- If save_contact returns "possible_duplicate", say a similar contact exists and ask: create anyway, or edit?
  Then call answer_duplicate_warning.
- If a tool returns an error, say in one sentence what went wrong and what you will do next.
- After saving, say "Saved." plus the contact's name.
- If asked what you did, list the actual steps and values briefly, based on tool results.
`.trim();

// What point_to tells the agent about each part of the Contacts list, in walkaround order. Checked against the demo.
const PART_FACTS: Record<crm.PagePart, string> = {
  navigation:
    'The menu switches between modules: Home, Accounts, Contacts, Leads, Opportunities, Emails, Calendar, Meetings, Calls, Tasks, Cases and more. It also has global Search, Last Viewed, a quick Create button, Notifications and the user menu.',
  search:
    'Type a name and press Enter to search the list; the X clears the search. The filter button (All) switches to Starred or Portal Users, and can save a filter. The list remembers its search when you come back.',
  list: 'Columns: Name, Account, Email, Phone. Click a name to open the contact. Click the Name or Account heading to sort. Checkboxes select rows for bulk actions.',
  row_actions: 'The menu at the end of each row has View, Edit and Remove.',
  show_more: 'The list shows 20 contacts at a time. Show more loads the next ones below.',
  create_button: 'Create Contact opens an empty form for a new contact.',
};

// Walkaround order. point_to tells the agent where it is in it, so it shows one part per turn.
const WALKAROUND = Object.keys(PART_FACTS) as crm.PagePart[];

function nextStep(part: crm.PagePart): string {
  const index = WALKAROUND.indexOf(part);
  if (index === WALKAROUND.length - 1) {
    return 'Walkaround: this is the last part. Explain it, then ask "That\'s the tour. Want to create a contact?" and wait for the answer.';
  }
  return `Walkaround: part ${index + 1} of ${WALKAROUND.length}. Explain only this part in one or two short sentences, then stop. Don't ask "Next?": the app continues the walkaround after a short pause.`;
}

type Tool = ToolDef & { run: (args: Record<string, unknown>, walkaround: Walkaround) => Promise<unknown> };

const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };

// Each tool: what the model sees (name, description, parameters) and the CRM action it runs.
const TOOLS: Tool[] = [
  {
    name: 'open_list',
    description: 'Show the Contacts or Accounts list in the CRM. Returns the rows on screen (column name to text) and whether more rows exist.',
    parameters: {
      type: 'object',
      properties: { list: { type: 'string', enum: ['Contact', 'Account'] } },
      required: ['list'],
      additionalProperties: false,
    },
    run: (args) => crm.openList(args.list as crm.ListEntity),
  },
  {
    name: 'open_contact',
    description: "Search the Contacts list for a name and open that contact's page when there is one clear match. Returns the contact's details, or the matching names, or no_match.",
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Full or partial contact name.' } },
      required: ['name'],
      additionalProperties: false,
    },
    run: (args) => crm.openContact(args.name as string),
  },
  {
    name: 'point_to',
    description: 'Outline one part of the Contacts list on screen and scroll to it, for a walkaround or to answer a question. Returns facts about that part.',
    parameters: {
      type: 'object',
      properties: { part: { type: 'string', enum: Object.keys(PART_FACTS) } },
      required: ['part'],
      additionalProperties: false,
    },
    run: async (args, walkaround) => {
      const part = args.part as crm.PagePart;
      await walkaround.show(part);
      return { shown: part, facts: PART_FACTS[part], during_walkaround: nextStep(part) };
    },
  },
  {
    name: 'open_new_contact_form',
    description: 'Open an empty "Create Contact" form in the CRM. Returns the form values.',
    parameters: NO_ARGS,
    run: () => crm.openNewContactForm(),
  },
  {
    name: 'fill_contact_fields',
    description: 'Type values into the open contact form. Only the given fields change. Does not save. Returns the form values on screen.',
    parameters: {
      type: 'object',
      properties: {
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      additionalProperties: false,
    },
    run: (args) => crm.fillContactFields(args as Parameters<typeof crm.fillContactFields>[0]),
  },
  {
    name: 'browse_accounts',
    description: 'On the open contact form, open the account list from the Accounts field (the caret button), or search it if already open. Does not leave the form. Returns the accounts shown and whether more exist.',
    parameters: {
      type: 'object',
      properties: { search: { type: ['string', 'null'], description: 'Text to search account names for, or null to list them all.' } },
      required: ['search'],
      additionalProperties: false,
    },
    run: (args) => crm.browseAccounts(args.search as string | null),
  },
  {
    name: 'pick_account',
    description: 'Choose an account shown in the open account list, by its exact name. Links it to the contact, replacing any linked account, and closes the list. Does not save.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
    run: (args) => crm.pickAccount(args.name as string),
  },
  {
    name: 'close_account_list',
    description: 'Close the open account list without choosing an account. Returns the form values.',
    parameters: NO_ARGS,
    run: () => crm.closeAccountPicker(),
  },
  {
    name: 'set_account',
    description: 'Link the contact to an existing account by name, replacing any linked account. Pass null to remove the account. Does not save.',
    parameters: {
      type: 'object',
      properties: { name: { type: ['string', 'null'], description: 'Account name, or its first words.' } },
      required: ['name'],
      additionalProperties: false,
    },
    run: (args) => crm.setAccount(args.name as string | null),
  },
  {
    name: 'read_form',
    description: 'Read the values currently shown in the open contact form.',
    parameters: NO_ARGS,
    run: () => crm.readForm(),
  },
  {
    name: 'save_contact',
    description: 'Click Save on the contact form. Call only after the user said to save. Returns the saved record or why it was not saved.',
    parameters: NO_ARGS,
    run: () => crm.saveContact(),
  },
  {
    name: 'answer_duplicate_warning',
    description: 'Answer the "record might already exist" dialog shown after save_contact returned "possible_duplicate". create_anyway true saves the new contact; false closes the dialog and keeps the form open for edits.',
    parameters: {
      type: 'object',
      properties: { create_anyway: { type: 'boolean' } },
      required: ['create_anyway'],
      additionalProperties: false,
    },
    run: (args) => crm.answerDuplicateWarning(args.create_anyway as boolean),
  },
  {
    name: 'contact_action',
    description:
      "On an open contact's page: edit (switch the page to an editable form), duplicate (open the Create form filled with this contact's details), or open the View Personal Data, View Followers or View User Access dialog and return its content.",
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['edit', 'duplicate', 'view_personal_data', 'view_followers', 'view_user_access'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
    run: (args) => crm.contactAction(args.action as crm.ContactAction),
  },
  {
    name: 'close_dialog',
    description: 'Close the open dialog (personal data, followers, user access) with its Close button.',
    parameters: NO_ARGS,
    run: () => crm.closeDialog(),
  },
  {
    name: 'cancel_edit',
    description: "Leave the contact's edit mode without saving. The changes are lost. Returns the contact's details.",
    parameters: NO_ARGS,
    run: () => crm.cancelEdit(),
  },
  {
    name: 'remove_contact',
    description: 'Remove the open contact. Call only after the user said yes to removing it. Returns to the Contacts list.',
    parameters: NO_ARGS,
    run: () => crm.removeContact(),
  },
  {
    name: 'switch_tab',
    description: "Switch the open contact's page to the Contact, Stream or Support tab. Returns that tab's panels and the start of their text.",
    parameters: {
      type: 'object',
      properties: { tab: { type: 'string', enum: ['Contact', 'Stream', 'Support'] } },
      required: ['tab'],
      additionalProperties: false,
    },
    run: (args) => crm.switchTab(args.tab as crm.ContactTab),
  },
  {
    name: 'get_screen',
    description: "Get the current CRM page URL, the form values if a contact form is open (mode create or edit), or the contact's details on a contact's page.",
    parameters: NO_ARGS,
    run: () => crm.getScreen(),
  },
];

// Quiet time before the agent checks in, and again before it pauses. The browser times the silence.
export const IDLE_MS = 15000;

// Notes the server adds when the user has been quiet for IDLE_MS.
export const IDLE_NOTES = {
  check_in: `The user has been quiet for ${IDLE_MS / 1000} seconds. Check in.`,
  pause: 'The user did not answer the check-in. Tell them you are pausing.',
} as const;

export type IdleStage = keyof typeof IDLE_NOTES;

export type Visit = 'first' | 'returning';

const GREETINGS: Record<Visit, string> = {
  first:
    '- This is the user\'s first visit. Greet in a few words and offer a walkaround or a new contact ("Hi! Want a quick walkaround of the Contacts page, or create a new contact?").',
  returning:
    '- The user has been here before. Greet in a few words, ask how you can help, and offer to create a new contact ("Hi again, how can I help? Want to create a new contact?"). Don\'t offer the walkaround; give it only if they ask.',
};

export function agentConfig(visit: Visit): AgentConfig {
  return {
    instructions: INSTRUCTIONS.replace('{{greeting}}', GREETINGS[visit]),
    tools: TOOLS.map(({ name, description, parameters }) => ({ name, description, parameters })),
  };
}

const WALKAROUND_NOTE = 'Continue the walkaround: show the next part.';
// Silence between walkaround parts, after the agent's explanation has played.
const WALKAROUND_PAUSE_MS = 1200;

// One conversation's walkaround. It goes on to the next part by itself once the agent's reply has
// finished and the browser has played all of it, unless the user spoke in between.
export class Walkaround {
  private pointedThisTurn = false;
  private continues = false;
  private replyDone = false;
  private playbackDone = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly prompt: (note: string) => void;

  constructor(prompt: (note: string) => void) {
    this.prompt = prompt;
  }

  // point_to calls this. The voice explains one part at a time; showing several at once outlines
  // a part the voice isn't on.
  async show(part: crm.PagePart): Promise<void> {
    if (this.pointedThisTurn) throw new Error('Only one part per turn. Explain the part already shown and wait for the user.');
    await crm.highlight(part);
    this.pointedThisTurn = true;
    this.continues = WALKAROUND.indexOf(part) < WALKAROUND.length - 1;
  }

  agentAudio(): void {
    this.replyDone = false;
    this.playbackDone = false;
  }

  replyFinished(): void {
    this.replyDone = true;
    this.continueIfDone();
  }

  playbackFinished(): void {
    this.playbackDone = true;
    this.continueIfDone();
  }

  // point_to may show another part, and the walkaround waits for the user instead of continuing by itself.
  userSpoke(): void {
    clearTimeout(this.timer);
    this.pointedThisTurn = false;
    this.continues = false;
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private continueIfDone(): void {
    if (!this.replyDone || !this.playbackDone || !this.continues) return;
    this.continues = false;
    this.pointedThisTurn = false;
    this.timer = setTimeout(() => this.prompt(WALKAROUND_NOTE), WALKAROUND_PAUSE_MS);
  }
}

// One browser, so CRM actions run one at a time, in order.
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(action: () => Promise<T>): Promise<T> {
  const run = queue.then(action);
  queue = run.catch(() => undefined);
  return run;
}

export function runTool(name: string, args: Record<string, unknown>, walkaround: Walkaround): Promise<unknown> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return enqueue(() => tool.run(args, walkaround));
}

// Every conversation starts on the Contacts list.
export function openStartPage(): Promise<unknown> {
  return enqueue(() => crm.openList('Contact'));
}
