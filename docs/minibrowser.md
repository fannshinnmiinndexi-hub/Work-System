# MiniBrowser

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/minibrowser-dark.png">
  <img alt="MiniBrowser showing the sample site" src="images/minibrowser-light.png">
</picture>

To receive sign-in links in MiniBrowser, choose **… → Set as default browser**, then select it for HTTP and HTTPS in Windows Settings. You can also choose MiniBrowser for local web pages, PDFs, images, and text or notes there, by file type. The installer registers MiniBrowser as an option; it does not change your choice. Links from other apps open in the active MiniBrowser profile.

If a sign-in page asks to return to a supported desktop app, MiniBrowser shows the site's origin, the app name, and the link type. Choose **Open app** only if you started the sign-in. **Cancel** leaves the app closed. Unknown and Windows system schemes stay blocked.

MiniBrowser is a floating browser. Pin it above other windows, resize it from an edge, or choose the 3:4 or 16:9 preset. Use its profiles to keep sign-ins, bookmarks, history and permissions separate. Type a website address, not a search query, or a local file (`file:///…` or `C:\…`). Use **Ctrl+O** or drop supported files on the tab bar or new-tab page. PDFs have their own viewer toolbar. Markdown renders read-only without loading images or running embedded HTML; large text files show a preview of the first 2 MiB. Work's files **…** menu has **Open in MiniBrowser** for the open file. It offers to save the passwords, emails, cards and addresses you submit, and when you click into a field one of them can fill, it offers them (a card's security code is never saved). The **…** menu includes downloads, history, **Passwords, emails, cards and addresses**, developer tools and **Exit**.

The Work button on a tab (**Open in Work**) moves it without refreshing it. The same button (**Recover**) or **Release MiniBrowser** in Work moves it back. Work can hold more than one moved tab, and opening other MiniBrowser tabs leaves those pages live. **F12** opens developer tools with the identity of the app showing the page.

Closing the last MiniBrowser window hides it to the tray. Double-click the tray icon or open the Start entry to bring it back. **Exit** closes MiniBrowser’s windows and tray, not Work’s. If only Work was opened, closing its last window exits the host.

## Let Claude use MiniBrowser

Claude Code outside Work, such as in the Claude app, can open and use web pages in MiniBrowser. Choose **… → Let Claude use MiniBrowser**; it is off until you do. That also adds the tools to Claude Code as `minibrowser`; sessions that are already open need a restart to see them.

- Each session has MiniBrowser windows of its own, one for each profile it uses. It can't see or use the tabs you opened.
- It has your profile's sign-ins, so it can act in your accounts. Claude is told to ask before it sends, posts, buys or deletes, but nothing in MiniBrowser enforces that. While the switch is on, any program running under your Windows account could use the same tools.
- A blue border shows the page it is working on, and leaves about 30 seconds after its last action. Use the page yourself and it waits until you have been away for 15 seconds. Amber means it needs you to sign in. It never fills in passwords.
- MiniBrowser starts by itself when Claude needs it. When a session ends, its pages stay open for you.

To add the tools by hand: `claude mcp add -s user minibrowser -- "<install>\work-mcp.exe" --minibrowser`.
