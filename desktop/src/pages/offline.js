'use strict';
const params = new URLSearchParams(location.search);
const reason = params.get('reason') || '';
const $ = (id) => document.getElementById(id);

$('server').value = params.get('server') || '';
if (reason === 'settings') {
  $('title').textContent = 'Server-Adresse';
  $('lead').textContent = 'Adresse des Tombola-Servers, z. B. https://tombola.kotte-truenas.de (im Schulnetz auch http://192.168.x.x:3000).';
  $('retry').textContent = 'Zurück zur Tombola';
  $('server').focus();
} else if (reason) {
  $('reason').textContent = `Fehler: ${reason}`;
  $('reason').hidden = false;
  $('retry').focus();
}

$('retry').addEventListener('click', () => window.webhus.retry());
$('server-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('error').hidden = true;
  const res = await window.webhus.setServer($('server').value);
  if (!res.ok) {
    $('error').textContent = res.error || 'Adresse ungültig.';
    $('error').hidden = false;
    $('server').focus();
  }
});
