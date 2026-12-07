document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('printBtn')?.addEventListener('click', () => window.print());
  // /admin/report?print=1 -> Druckdialog direkt öffnen ("Als PDF speichern")
  if (new URLSearchParams(location.search).get('print') === '1') setTimeout(() => window.print(), 400);
});
