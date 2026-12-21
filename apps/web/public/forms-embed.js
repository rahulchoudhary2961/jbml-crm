// Puts a web form on any page: <script src=".../forms-embed.js" data-form="KEY" async></script>
(function () {
  var s = document.currentScript || document.querySelector('script[data-form]');
  if (!s) return;
  var key = s.getAttribute('data-form');
  if (!key || !/^[A-Za-z0-9_-]{1,100}$/.test(key)) return;
  var origin = new URL(s.src, location.href).origin;
  var f = document.createElement('iframe');
  f.src = origin + '/f/' + encodeURIComponent(key);
  f.title = 'Contact form';
  f.style.cssText = 'width:100%;max-width:520px;height:640px;border:0';
  s.parentNode.insertBefore(f, s);
  window.addEventListener('message', function (e) {
    if (e.origin !== origin || !e.data || e.data.type !== 'crm-form-height' || e.data.key !== key) return;
    f.style.height = Math.max(200, Math.min(4000, Number(e.data.height) || 640)) + 'px';
  });
})();
