/* Deliberately classic JavaScript: this screen must survive a module parse/load failure. */
(function () {
  'use strict';
  var ready = false, shown = false;
  // Match preferredLanguage in ui-language.ts before modules are available.
  var stored;
  try { stored = window.localStorage.getItem('folio.ui.language'); } catch (_) {}
  var english = stored === 'en' || (stored !== 'ko' && !/^ko(?:-|$)/i.test(navigator.language));
  function text(ko, en) { return english ? en : ko; }
  document.documentElement.lang = text('ko', 'en');
  var status = document.getElementById('launch-status');
  if (status) status.textContent = text('실행 준비 중…', 'Starting Folio…');
  function fail(message) {
    if (ready || shown) return;
    shown = true;
    var root = document.getElementById('app');
    if (!root) return;
    var panel = document.createElement('main');
    panel.className = 'launch-error';
    var heading = document.createElement('h1');
    heading.textContent = text('Folio를 준비하지 못했습니다', 'Folio couldn’t start');
    var help = document.createElement('p');
    help.textContent = text('앱을 다시 열어 주세요. 같은 문제가 반복되면 아래 내용을 복사해 보내 주세요.',
      'Reopen Folio. If the problem continues, copy the details below and send them to us.');
    var details = document.createElement('textarea');
    details.readOnly = true;
    details.rows = 8;
    details.setAttribute('aria-label', text('실행 오류 내용', 'Startup error details'));
    details.value = 'Folio 0.1.0-beta.1\n' + String(message).slice(0, 4000) + '\n\n' + navigator.userAgent;
    var copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = text('오류 내용 복사', 'Copy error details');
    copy.onclick = function () {
      details.focus(); details.select();
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (_) {}
      copy.textContent = copied ? text('복사했습니다', 'Copied') : text('선택한 내용을 복사해 주세요', 'Copy the selected text');
    };
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = text('다시 시도', 'Try again');
    retry.onclick = function () { window.location.reload(); };
    panel.appendChild(heading); panel.appendChild(help); panel.appendChild(details);
    panel.appendChild(copy); panel.appendChild(retry);
    root.textContent = ''; root.appendChild(panel);
  }
  function onError(event) {
    var target = event.target;
    if (target && target.tagName && target.tagName !== 'SCRIPT') return;
    fail(event.message || text('앱의 화면 파일을 불러오지 못했습니다.', 'Couldn’t load the app interface.'));
  }
  function onRejection(event) {
    var reason = event.reason;
    fail(reason && reason.message ? reason.message : String(reason));
  }
  var timeout = window.setTimeout(function () {
    fail(text('첫 화면 준비 시간이 초과되었습니다.', 'Folio timed out while starting.'));
  }, 30000);
  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', onRejection);
  window.addEventListener('officer-startup-ready', function () {
    ready = true;
    window.clearTimeout(timeout);
    window.removeEventListener('error', onError, true);
    window.removeEventListener('unhandledrejection', onRejection);
  }, { once: true });
}());
