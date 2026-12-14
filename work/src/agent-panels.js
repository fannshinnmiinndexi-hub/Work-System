// While an agent works in a panel of Work's (Browser, Terminal, Files; agent-bridge.cjs), a border goes
// around all of it. It is drawn in a window of its own above the panel (agent-frame.cjs), since a page's
// native view sits above Work's HTML; this tells that window where the panel is. None while the panel
// doesn't show, or a menu or a question of Work's is over it.
const covered = () => {
  const on = (name) => document.body.classList.contains(name);
  return on('resizing') || on('rm-open') || (on('chat-on') && !on('chat-right')) || !!document.querySelector('.popup-menu, .prompt-overlay');
};

export class AgentPanels {
  constructor(app) { this.app = app; this.names = []; this.places = {}; }

  // From main: the panels in use now, by name.
  using(names) {
    this.names = names;
    this.places = {};
    this.place();
    this.follow();
  }

  follow() {
    if (this.following || !this.names.length) return;
    this.following = true;
    const step = () => {
      if (!this.names.length) { this.following = false; return; }
      this.place();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  place() {
    const none = !this.names.length || covered();
    for (const name of this.names) {
      const body = this.app.ctrl[name]?.bodyEl;
      const r = !none && body?.isConnected && body.getClientRects().length ? (body.closest('.dv-groupview') || body).getBoundingClientRect() : null;
      const key = r ? [r.x, r.y, r.width, r.height, devicePixelRatio].join(',') : 'none';
      if (this.places[name] === key) continue;
      this.places[name] = key;
      window.cw.agentPanel(name, r && { x: r.x, y: r.y, width: r.width, height: r.height });
    }
  }
}
