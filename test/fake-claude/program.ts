/**
 * Stands in for the `claude` program in tests. Its answers copy the ones Claude Code 2.1.351 gave, with invented details.
 *
 * Start it as `node program.ts <folder> <Claude's own arguments>`. Node.js runs it without a build, so apart from types it
 * can only import files that are named in full and need nothing from a package.
 */
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { showAlive } from './alive.ts';
import { holdConversation, readScenario } from './conversation.ts';
import type { Call, Scenario } from './scenario';

const SIGN_INS = {
  none: { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' },
  subscription: {
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'owner@fake-account.example',
    orgId: 'fake-organisation-id',
    orgName: "Fake Owner's Organisation",
    subscriptionType: 'pro',
  },
  apiKey: { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' },
  apiKeyHelper: { loggedIn: true, authMethod: 'api_key_helper', apiProvider: 'firstParty', apiKeySource: 'apiKeyHelper' },
  cloudProvider: { loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' },
  // Invented. Claude may add ways to sign in that SidePiper has never heard of.
  somethingNew: { loggedIn: true, authMethod: 'something_new', apiProvider: 'firstParty', subscriptionType: 'pro' },
} satisfies Record<Scenario['signIn'], object>;

async function main([folder = '.', ...given]: string[]): Promise<void> {
  const mark = await showAlive(folder);
  appendFileSync(join(folder, 'calls.jsonl'), `${JSON.stringify({ mark, args: given } satisfies Call)}\n`);
  const scenario = readScenario(folder);

  if (scenario.fault === 'hangs') {
    // Ends by itself after a while, so that a failed test leaves nothing running.
    setTimeout(() => process.exit(3), 60_000);
    return;
  }
  const leavesSettingsOut = given[0] === '--setting-sources' && given[1] === '';
  // The real program refuses this way of answering without "--verbose".
  const asksForConversation = ['-p', '--verbose', '--input-format stream-json', '--output-format stream-json'];
  const question = given.slice(leavesSettingsOut ? 2 : 0).join(' ');
  if (asksForConversation.every((option) => question.includes(option))) {
    await holdConversation(folder, mark, given);
    return;
  }
  switch (question) {
    case '--version':
      console.log('2.1.351 (Claude Code)');
      break;
    case 'auth status':
      answerSignIn(scenario, leavesSettingsOut);
      break;
    case 'plugin list --json':
      if (scenario.knowsNoSkillList === true) process.exitCode = 1;
      else console.log(JSON.stringify(listPlugins(scenario, leavesSettingsOut), null, 2));
      break;
    default:
      console.error(`The fake Claude doesn't know this question: ${question}`);
      process.exitCode = 2;
  }
}

/** Which ones are switched on is a setting of the owner's. Those that come with Claude Code have no folder. */
function listPlugins({ plugins = [] }: Scenario, leavesSettingsOut: boolean): object[] {
  const installed = plugins.map(({ folder: installPath, enabled }, index) => ({ id: `plugin-${String(index)}@fake-market`, version: '1.0.0', scope: 'user', enabled: enabled && !leavesSettingsOut, installPath }));
  return [...installed, { id: 'cc-plugin-agents-md@builtin', version: 'unknown', scope: 'user', enabled: true, displayName: 'AGENTS.md' }];
}

function answerSignIn({ signIn, apiKeyInUserSettings = false, fault, loginExpiresAt }: Scenario, leavesSettingsOut: boolean): void {
  if (fault === 'notJson') {
    console.log('You are signed in as owner@fake-account.example');
    return;
  }
  if (fault === 'otherFormat') {
    console.log(JSON.stringify({ account: { signedIn: 'yes', email: 'owner@fake-account.example' } }));
    return;
  }
  const answer = SIGN_INS[apiKeyInUserSettings && !leavesSettingsOut ? 'apiKey' : signIn];
  const folders = { projectsDirectory: '/home/fake-owner/projects', configDirectory: '/home/fake-owner/.claude' };
  const ends = answer.loggedIn && loginExpiresAt !== undefined ? { loginExpiresAt } : {};
  console.log(JSON.stringify({ ...answer, ...ends, ...folders }, null, 2));
  // Claude calls "signed out" a failure, although it answers in full.
  if (!answer.loggedIn) process.exitCode = 1;
}

await main(process.argv.slice(2));
