import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/**
 * Ways to open a connection. The extension may reach only the configured server and apps that SidePiper started
 * (CLAUDE.md, security rule 4), so only the two files that do that may use them, each only what it needs. The panel may
 * use none. A rule can be got around on purpose; the recorded session in the tests is the proof (Task 14.10).
 */
const NETWORK_MODULES = ['http', 'https', 'net', 'tls', 'http2', 'dgram', 'undici'];
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'WebTransport', 'RTCPeerConnection'];
const GLOBAL_OBJECTS = '/^(globalThis|global|window|self|top|parent|frames)$/';
const NETWORK_NAME = `/^(${NETWORK_GLOBALS.join('|')})$/`;
const ONLY_THERE =
  'Network code stays in apps/extension/src/connection/ask.ts and apps/extension/src/commands/checkUrl.ts, so that every request can be checked there.';

/** The rules for network code, with these modules allowed, and isIP and BlockList from net, which open nothing. */
function networkRules({ allowed = [], canCheckAddresses = true } = {}) {
  const banned = NETWORK_MODULES.filter((name) => !allowed.includes(name));
  const names = `/^(node:)?(${banned.join('|')})$/`;
  const paths = banned.flatMap((name) =>
    [name, `node:${name}`].map((spelling) => ({
      name: spelling,
      allowTypeImports: true,
      message: ONLY_THERE,
      ...(name === 'net' && canCheckAddresses && { allowImportNames: ['isIP', 'BlockList'] }),
    })),
  );
  const moduleLoaders = ['module', 'node:module'].map((name) => ({ name, importNames: ['createRequire'], message: ONLY_THERE }));
  return {
    'no-restricted-imports': ['error', { paths: [...paths, ...moduleLoaders] }],
    'no-restricted-globals': ['error', ...NETWORK_GLOBALS.map((name) => ({ name, message: ONLY_THERE }))],
    'no-restricted-syntax': [
      'error',
      ...[
        `ImportExpression[source.value=${names}]`,
        "ImportExpression:not([source.type='Literal'])",
        `CallExpression[callee.name='require'][arguments.0.value=${names}]`,
        "CallExpression[callee.name='require']:not([arguments.0.type='Literal'])",
        "CallExpression[callee.property.name='require']",
        `TSImportEqualsDeclaration[moduleReference.expression.value=${names}]`,
        `MemberExpression[object.name=${GLOBAL_OBJECTS}][property.name=${NETWORK_NAME}]`,
        `MemberExpression[object.name=${GLOBAL_OBJECTS}][property.value=${NETWORK_NAME}]`,
        `VariableDeclarator[init.name=${GLOBAL_OBJECTS}] > ObjectPattern > Property[key.name=${NETWORK_NAME}]`,
        "MemberExpression[property.name='sendBeacon']",
        "MemberExpression[object.name='process'][property.name=/^(binding|_linkedBinding|dlopen)$/]",
      ].map((selector) => ({ selector, message: ONLY_THERE })),
    ],
  };
}

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/']),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      // Numbers read fine in messages. Objects, null and undefined still fail.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  { files: ['apps/extension/panel/**/*.{ts,tsx}'], extends: [reactHooks.configs.flat.recommended] },
  { files: ['apps/extension/src/**/*.ts'], rules: networkRules() },
  { files: ['apps/extension/src/connection/ask.ts'], rules: networkRules({ allowed: ['http', 'https'] }) },
  { files: ['apps/extension/src/commands/checkUrl.ts'], rules: networkRules({ allowed: ['http'] }) },
  { files: ['apps/extension/panel/**/*.{ts,tsx}'], rules: networkRules({ canCheckAddresses: false }) },
);
