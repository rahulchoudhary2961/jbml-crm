// Puts the website chat on any page: <script src=".../chat-embed.js" data-chat="KEY" async></script>
// A round button in the corner opens the chat in a frame served by our app; on a phone the chat fills the screen.
(function () {
  var s = document.currentScript || document.querySelector('script[data-chat]');
  if (!s) return;
  var key = s.getAttribute('data-chat');
  if (!key || !/^[A-Za-z0-9_-]{20,64}$/.test(key)) return;
  var origin = new URL(s.src, location.href).origin;
  var open = false;
  var frame = null;

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Open chat');
  btn.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483000;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:#1D4ED8;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.1),0 4px 12px rgba(0,0,0,.15);font:600 24px/56px system-ui,sans-serif';
  btn.textContent = '\u2709';

  function size() {
    if (!frame) return;
    var small = window.innerWidth <= 480;
    frame.style.cssText = small
      ? 'position:fixed;inset:0;width:100%;height:100%;z-index:2147483001;border:0;background:#fff'
      : 'position:fixed;right:16px;bottom:84px;width:370px;height:560px;max-height:calc(100vh - 100px);z-index:2147483001;border:1px solid #E5E5E5;border-radius:12px;background:#fff;box-shadow:0 4px 24px rgba(0,0,0,.18)';
    frame.style.display = open ? 'block' : 'none';
  }
  function toggle(to) {
    open = to;
    if (open && !frame) {
      frame = document.createElement('iframe');
      frame.src = origin + '/c/' + encodeURIComponent(key);
      frame.title = 'Chat';
      document.body.appendChild(frame);
    }
    btn.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '\u00d7' : '\u2709';
    size();
  }
  btn.addEventListener('click', function () { toggle(!open); });
  window.addEventListener('resize', size);
  window.addEventListener('message', function (e) {
    if (e.origin !== origin || !e.data || e.data.type !== 'crm-chat-close' || e.data.key !== key) return;
    toggle(false);
  });
  function mount() { document.body.appendChild(btn); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
