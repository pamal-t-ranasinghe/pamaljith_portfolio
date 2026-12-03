/* Blog behaviour: footer year, theme toggle, copy buttons on code blocks. */
(function () {
  var yr = document.getElementById('yr');
  if (yr) yr.textContent = new Date().getFullYear();

  var root = document.documentElement;
  var btn = document.getElementById('theme');
  function setIcon() { if (btn) btn.textContent = root.dataset.theme === 'light' ? '☾' : '☀'; }
  if (btn) {
    btn.addEventListener('click', function () {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      setIcon();
    });
  }
  setIcon();

  document.querySelectorAll('.code .copy').forEach(function (b) {
    b.addEventListener('click', function () {
      var code = b.closest('.code').querySelector('code');
      var text = code ? code.textContent : '';
      var done = function () {
        b.textContent = 'Copied';
        setTimeout(function () { b.textContent = 'Copy'; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {});
      }
    });
  });
})();
