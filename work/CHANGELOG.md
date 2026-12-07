# Changelog

## 0.7.15 — 2026-11-26

- The browser panel is a one-time browser. Pages share an in-memory session that never touches the disk and is wiped when the last Work window closes: no sign-ins, cookies, site storage or cache are kept. The data earlier versions kept (`Partitions\browser` in Work's data folder) is deleted on start. Pages moved from MiniBrowser keep MiniBrowser's profile, as before.
- **F12** opens developer tools for the selected page, and closes them again. **Developer tools** in the browser **…** menu now works for pages moved from MiniBrowser too. The tools open in a window with Work's icon and taskbar entry; before, they carried MiniBrowser's, since both apps share one process.
- **Open MiniBrowser** in the browser **…** menu, when no MiniBrowser window is showing: opens it at its default 3:4 size (480 × 640), centred on the Work window.
- Pop-up windows from a moved page open over Work, with Work's icon.
- Use with MiniBrowser 1.9.12, which allows developer tools on its pages.

## 0.7.14 — 2026-11-25

- Fix: a MiniBrowser page in Work flashed when you clicked a browser tab (even the one already selected) or the ⋯ button. Any press on the browser panel's header hid the page in case the panel was being dragged. Now the page hides only once a panel drag starts.
- Use with MiniBrowser 1.9.11, where a middle click on a tab closes it.

## 0.7.13 — 2026-11-25

- MiniBrowser tabs stay in Work until you give them back with **Release MiniBrowser** or MiniBrowser's Work button. Closing the browser panel hides them; they come back with it. Each **Open in Work** or **Take over MiniBrowser** adds a tab instead of replacing the selected one.
- Work's menus show above a MiniBrowser page, which stays live under them. Before, a picture took the page's place while a menu was open, so the page sometimes went blank or flashed.
- **Hide top bars** also hides the browser's address bar. When the title bar peeks in above a MiniBrowser page, the page slides down under it without resizing.
- Use with MiniBrowser 1.9.10.

## 0.7.12 — 2026-11-25

- Dark mode is back to Work's original greys (as in 0.7.10), in the window, terminal and source editor. MiniBrowser keeps its green dark mode.
- The source editor opens in dark when Work is dark.
- **Open in Work** still shows only the browser.

## 0.7.11 — 2026-11-25

- New dark mode, MiniBrowser's design in purple: purple-black bars, a grey-purple page and fluorescent purple accents (buttons that are on, the active tab, focus rings, links, the outline marker, the terminal and editor cursor). Every grey carries a little of the purple, so the greys and the accent match. The terminal and the source editor use the same colours.
- **Open in Work** from MiniBrowser shows only the browser: the files panel closes and its button is off. Its open files come back with the files button. A terminal that was open stays. A link that opens another tab from a page in Work leaves the layout as it is.
- Use with MiniBrowser 1.9.9. It fixes a page taken over with **Take over MiniBrowser** disconnecting when it navigates, a fault since 1.9.8.

## 0.7.10 — 2026-11-25

- Work and MiniBrowser stay in step while pages are in Work. Switching tabs in either one switches the other, so MiniBrowser's shortcuts, full screen and menus act on the page you are looking at. Before, after a link opened a second tab, the first page in Work was still a background tab in MiniBrowser.
- The page you switch to in Work gets the keyboard focus.
- A right-click on a page in Work opens its menu in Work, not on MiniBrowser's window.
- The ✕ on a MiniBrowser tab in Work closes it in both browsers. **Release MiniBrowser** in the ⋯ menu still gives the page back to MiniBrowser.
- Use with MiniBrowser 1.9.6.

## 0.7.9 — 2026-11-25

- A link that opens a new tab from a MiniBrowser page in Work now opens in Work as another Work tab, instead of only in MiniBrowser. The first page stays in Work too, so both browsers stay in sync.
- Dev servers are read from both `.work/launch.json` and `.claude/launch.json`. When both name the same server, `.work` wins. Under the list there is a link to each file; `.work/launch.json` is created only when the folder has neither.
- Use with MiniBrowser 1.9.5.

## 0.7.8 — 2026-11-25

- The `</> Work` name now hides only when the title-bar buttons would run into it, not below a fixed 720px width.
- A MiniBrowser page moved into Work stays visible under Work's menus: while a menu or prompt is open, a picture of the page stands in for it, so the menu shows above the page instead of the page going blank.
- **Open in Work** with no Work window open uses the folder Work last opened, if it still exists, and asks only when there is none.
- Use with MiniBrowser 1.9.4.

## 0.7.7 — 2026-11-25

- Browser pages follow Work's light/dark button: in dark, pages without their own dark mode are darkened, and the others get their dark look. Set per page, so MiniBrowser's pages keep MiniBrowser's own choice.
- Book mode is now 4:3 at the same height (80% of the screen), so the window is wider.
- In a narrow window the `</> Work` name hides, so the title-bar buttons and window controls no longer cover it.
- Use with MiniBrowser 1.9.3, which no longer updates itself and needs no signed build.

## 0.7.6 — 2026-11-25

- Fix: after `work` in cmd or PowerShell, the terminal window stayed open when MiniBrowser was not yet running. Work.exe passed handles to that console on to MiniBrowser, which kept the window alive. Work now restarts itself without the console first (as before the shared process), then starts MiniBrowser.
- New **pin** button and Ctrl+Shift+P: keep the Work window above other windows, as in MiniBrowser.
- With MiniBrowser 1.9.3, MiniBrowser's **Exit** (tray or ⋯ menu) closes only MiniBrowser while a Work window is open.

## 0.7.5 — 2026-11-25

- Fix: `work` in cmd left the cmd window open after Work opened. MiniBrowser, which hosts Work, attached to that console and kept it alive. It now starts without attaching.
- New **Aa** button (text zoom). While it is on, Ctrl + / - / 0 size only the text in the files panel (reading view, side view, source editor); the bars and file tree keep their size. Turning it on or off keeps the reading size. Work remembers the choice.
- New **book** button: a 3:4 window, 80% of the screen's height, centered. Pressed again, the window goes back to the default size. While on, resizing keeps 3:4; maximizing ends it.
- New **hide bars** button and Ctrl+Shift+H: hides the title bar, panel headers and path rows. Moving the mouse to the top edge shows the title bar over the content.

## 0.7.4

- The browser address bar no longer uses a default search engine. Unrecognized text stays in the address bar for editing.

## 0.7.3

- MiniBrowser tabs stay in Work while you use other tabs. Taking over into the selected MiniBrowser tab replaces only that tab; selecting a new Work tab gives the next takeover its own place.
- The external command prompt closes after the Work window opens; terminals inside Work stay open.

## 0.7.2

- Work reads dev servers from `.work/launch.json`. A new tab without a workspace no longer shows a red warning.

## 0.7.1

- Work starts visibly from its Windows shortcut and has a separate taskbar identity from MiniBrowser. Opening another Work tab no longer disconnects the MiniBrowser takeover.

## 0.7.0

- Installed Work and MiniBrowser 1.9.0 share a browser process so **Open in Work** moves the actual live tab instead of mirroring it. Both apps retain their original data.

## 0.6.7

- MiniBrowser takeover now needs only the **Share tab** confirmation, not a numeric code. Update MiniBrowser to 1.8.7 too.

## 0.6.6

- A MiniBrowser tab taken over in Work now fits the browser panel and reflows as it resizes. Frames are sent directly as JPEG bytes, without an extra wait after each capture.

## 0.6.5 — 2026-11-24

- Browser tools for agents can now go to a site's next page. Before, `inspect` gave only the visible text, so agents had to guess CSS selectors to click.
  - `inspect` lists clickable elements with ref numbers, text and links, gives the page's `rel=next` link and the scroll position, and reads long pages in parts (`offset`) instead of stopping at 50,000 characters.
  - `click` takes a ref, visible text (such as "Next" or "下一页") or a selector, clicks with a real mouse click, waits for the page to load and settle, and says what it clicked and whether the page changed.
  - `fill` takes a ref, label or selector, and works with React-style inputs, select boxes and editable areas.
  - New `scroll` tool (down, up, top, bottom, or to a ref) that waits for content loaded on scroll. `navigate` takes `back` and `forward` and waits for the page.
  - The terminal connector (`WORKSPACE_BROWSER_CLI`) has the same commands; see its guide.

## 0.6.4 — 2026-11-23

- The Markdown reading view now shows inline and centered LaTeX formulas with bundled KaTeX fonts. Math also works in footnotes and needs no network connection.

## 0.6.3 — 2026-11-21

- Fix: deleting a selection in a long input could also delete the text before it. The input box is fixed to the bottom and shrinks as lines go, so positions are now counted in lines from the top of the input, not in screen rows.
- Fix: when the input is taller than its box (Claude Code shows "↑ N more"), the editing keys stopped working. The box is now found by its two rule lines, and the hidden lines are counted.
- Ctrl+A, then Backspace, Delete, typing or Ctrl+X, empties the whole input, hidden lines included: Work deletes until Claude Code shows the empty input. With hidden lines, Copy and Quote take only the visible part, and Work says so.
- Fix: an input starting with a space no longer counts as empty.

## 0.6.2 — 2026-11-21

- Terminal: Claude Code's input box edits like a text box.
  - Shift+Enter: a new line.
  - Ctrl+A: select all the input. Shift+Left/Right/Home/End: select from the caret. A mouse drag in the input selects too.
  - With a selection: Backspace or Delete removes it, typing replaces it, Ctrl+X cuts it.
  - Ctrl+Backspace / Ctrl+Delete: delete a word. Ctrl+Left / Ctrl+Right: move by a word. Ctrl+Z: undo.
  - Click in the input: put the caret there.
- Copy (button, Ctrl+C, Ctrl+X) drops the padding spaces at the end of each line.
- Ctrl+V pastes as one block (bracketed paste) where the program supports it, so a pasted text of several lines is not sent line by line.

## 0.6.1 — 2026-11-21

- Fix: the selection bar now works in programs that track the mouse, such as Claude Code. A left drag always selects in the terminal (like Shift+drag elsewhere), and mouse moves don't reach the program while you select or while a selection is up. The wheel still scrolls the program.
- Terminals start Claude Code in its fullscreen renderer (`CLAUDE_CODE_NO_FLICKER=1`), so its input stays at the bottom, also after Claude Code turned fullscreen off by itself. Set the variable to `0` before starting Work to keep the classic view.
- Fix: a selection is no longer cleared while Claude Code's fullscreen view redraws.

## 0.6.0 — 2026-11-21

- Terminal: selecting text shows Copy, Quote and Side chat.
  - Quote types the selection into the input as a Markdown quote, only into programs that take bracketed paste (such as Claude Code); elsewhere it copies it.
  - Side chat opens a new tab, runs `claude-minimal` and quotes the selection into it.
- Terminal: a mic button starts Windows voice typing (Win+H) in the terminal.
- Fix: long text from a Chinese input method no longer shifts the terminal sideways.

## 0.5.1

- Up and Down scroll softly: a tap eases out, holding glides at a steady pace.

## 0.5.0

- Up and Down scroll the Markdown reading view, the side view and large images, also while the file tree has focus.
