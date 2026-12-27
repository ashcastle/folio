/** Officer keeps file actions in its host; editor controls stay in scrollable rows. */
export function installOfficerChrome(): void {
  if (new URLSearchParams(location.search).get('layout') === 'mobile') {
    document.documentElement.classList.add('officer-mobile');
  }
  // A scrolling row clips absolute-positioned popovers. Keep them attached to
  // their controls visually, but fixed to the viewport (including keyboard use).
  const placePopovers = () => {
    document.querySelectorAll<HTMLElement>('#style-bar .sb-dropdown-menu, #style-bar .sb-hl-palette').forEach(menu => {
      if (getComputedStyle(menu).display === 'none') return;
      const anchor = menu.parentElement?.getBoundingClientRect();
      if (!anchor) return;
      menu.style.left = `${Math.max(4, Math.min(anchor.left, innerWidth - menu.offsetWidth - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(anchor.bottom + 2, innerHeight - menu.offsetHeight - 4))}px`;
    });
  };
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; placePopovers(); });
  };
  document.addEventListener('click', schedule, true);
  document.getElementById('style-bar')?.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
}
