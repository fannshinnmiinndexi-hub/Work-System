// The connection code the login form accepts. It must match parseCode in
// work/electron/remote-wire.cjs; work/test/remote-code-pattern.test.mjs checks the two agree.
const route = '[A-Za-z0-9_-]{27}';
const account = '[A-Za-z0-9_-]{16}';
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
export const CODE_MAX = 112;
export const CODE_PATTERN = new RegExp(`^(?:WR1\\.${route}\\.${account}|WR2\\.${route}\\.${account}\\.${label})$`);
export const isCode = (value) => typeof value === 'string' && value.length <= CODE_MAX && CODE_PATTERN.test(value.trim());
