# Register Work's agent tools by hand. Work adds them itself on start (browser … menu, Agent tools…);
# use this only if you manage your MCP servers yourself. Run it in PowerShell with the install folder:
#   .\agent-tools.ps1 -Install "$env:LOCALAPPDATA\Programs\Work"
param([Parameter(Mandatory)] [string] $Install)

$mcp = Join-Path $Install 'work-mcp.exe'
if (-not (Test-Path $mcp)) { throw "No work-mcp.exe in $Install." }

# work-browser: Work's live browser tabs. work-computer: other apps on this PC, each with your OK.
if (Get-Command claude -ErrorAction SilentlyContinue) {
    claude mcp add -s user work-browser -- "$mcp"
    claude mcp add -s user work-computer -- "$mcp" --computer
}
if (Get-Command codex -ErrorAction SilentlyContinue) {
    codex mcp add work-browser -- "$mcp"
    codex mcp add work-computer -- "$mcp" --computer
}
if (Get-Command grok -ErrorAction SilentlyContinue) {
    grok mcp add -s user work-browser -- "$mcp"
    grok mcp add -s user work-computer -- "$mcp" --computer
}
