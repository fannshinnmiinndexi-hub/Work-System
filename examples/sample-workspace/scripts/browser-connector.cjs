// Runs Work's own browser connector (see $env:WORKSPACE_BROWSER_GUIDE); it needs a Work terminal.
if (!process.env.WORKSPACE_BROWSER_CLI) {
  console.error('Run in the Work terminal: node scripts/browser-connector.cjs inspect');
  process.exit(1);
}
require(process.env.WORKSPACE_BROWSER_CLI);
