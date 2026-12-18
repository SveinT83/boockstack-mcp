import { type manage, type people, type Scope } from './access.js';
import { escapeHtml as esc, page } from './html.js';

function format(scopes: Scope[]) {
  return scopes
    .map((t) => t.book + (t.chapter ? '/' + t.chapter : t.page ? '#' + t.page : ''))
    .join(', ');
}
export function consolePage(
  view: Awaited<ReturnType<typeof manage>>,
  csrf: string,
  users: ReturnType<typeof people>,
) {
  const hidden = (name: string, value: string | number) =>
    `<input type="hidden" name="${name}" value="${esc(String(value))}">`;
  const start = (action: string) =>
    `<form method="post" action="/setup/${action}">${hidden('csrf', csrf)}`;
  const admins = users
    .map(
      (u) =>
        start('admin') +
        hidden('subject', u.subject) +
        `<label><input type="checkbox" name="admin" value="yes" ${u.admin ? 'checked' : ''} ${u.fixed ? 'disabled' : ''}> ${esc(u.label)}</label><small>Keycloak · ${esc(u.subject)}</small>${u.fixed ? '' : '<button>Lagre administratorrolle</button>'}</form>`,
    )
    .join('');
  const reader = view.provision
    ? start('machines') +
      hidden('revision', view.sharedRevision) +
      `<label>Felles leserolle<input name="targets" value="${esc(format(view.reader))}"></label><button name="action" value="reader">Lagre felles lesetilgang</button></form>`
    : '';
  const forms = view.agents
    .map((a) => {
      const form =
        start('machines') + hidden('subject', a.subject) + hidden('revision', a.revision);
      const areas = a.allowed
        .map(
          (w) =>
            `<option value="${esc(w.area)}" ${a.role === w.area ? 'selected' : ''}>${esc(w.area)}</option>`,
        )
        .join('');
      const flexible = a.flexible && view.provision;
      return `<details><summary>${esc(a.label ?? a.subject)} · ${a.revoked ? 'Tilbakekalt' : a.active ? 'Aktiv' : 'Ikke aktiv'} · ${esc(a.role)}</summary>
  <p>${esc(a.userId ?? 'Eksisterende maskinnøkkel')} · revisjon ${a.revision} · utløper ${esc(a.expiresAt)}</p>
  <p>BookStack-token ${a.connection.connected ? 'lagret' : 'mangler'}. Eier må kontrolleres manuelt.</p>
  ${!view.delegated && a.nativeSource === 'vault' ? '<details><summary>Hemmelighetslager · ' + (a.staged ? 'Token lagret' : 'Tomt') + '</summary>' + start('machine-token') + hidden('subject', a.subject) + '<label>BookStack Token ID<input type="password" name="tokenId" required autocomplete="off"></label><label>BookStack Token Secret<input type="password" name="tokenSecret" required autocomplete="new-password"></label><label><input type="checkbox" required name="dedicated" value="yes"> Jeg bekrefter at tokenet tilhører en avgrenset maskinkonto uten administrasjon eller bred Viewer-rolle.</label><button>Test og lagre kryptert</button></form></details>' : ''}
  <p>Lesing · ${esc(format(a.effective.read)) || 'Ingen'}<br>Skriving · ${esc(format(a.effective.write)) || 'Ingen'}</p>
  ${
    a.active
      ? form +
        (flexible
          ? `<label>Ekstra lesetilgang<input name="read" value="${esc(format(a.extraRead ?? []))}"></label><label>Fagområde (tomt for leser)<input name="area" pattern="[a-z0-9][a-z0-9-]{0,63}" value="${a.role === 'reader' ? '' : esc(a.role)}"></label>`
          : `<label>Rolle<select name="area"><option value="">Leser</option>${areas}</select></label><pre>${esc(JSON.stringify(a.allowed, null, 2))}</pre>`) +
        `
  <label>Skriveområde (tøm feltet for leser)<input name="targets" value="${esc(format(a.effective.write))}"></label>
  <button name="action" value="assign">Lagre rolle og omfang</button></form>`
      : ''
  }
  ${!view.provision ? '' : form + `<label>SHA-256 fra LiteLLM for ny nøkkel<input name="keyHash" ${a.active || a.revoked ? 'required' : ''} pattern="[0-9a-f]{64}" autocomplete="off"></label><small>Bruk kun nøkkelhash. Ved første binding brukes den registrerte nøkkelen hvis feltet er tomt.</small><button name="action" value="${a.active ? 'rotate' : 'bind'}">${a.active ? 'Roter binding' : 'Opprett lesebinding'}</button></form>` + (a.active ? (a.nativeSource !== 'existing' ? form + '<button name="action" value="refresh">Hent nytt BookStack-token fra lageret</button></form>' : '') + form + '<button class="danger" name="action" value="revoke">Tilbakekall tilgang</button></form>' : '')}</details>`;
    })
    .join('');
  return page(
    'Maskintilganger',
    `<a href="/setup">Min tilkobling</a><p>BookStack håndhever også egne rettigheter. Faktisk tilgang kan være smalere.</p>
 ${admins ? '<details><summary>Administratorer via Keycloak</summary>' + admins + '</details>' : ''}
 <p class="notice">Opprett API-token manuelt i BookStack for en avgrenset maskinkonto. Legg tokenet i det godkjente hemmelighetslageret. Lever ny LiteLLM-nøkkel via gatewayen før rotasjon. Ingen rå nøkkel skal legges inn her.</p>
 <p>Bruk kommaseparerte ID-er. 12 betyr hele bok 12, 12/34 betyr kapittel 34 i bok 12 og 12#56 betyr kun lesing av side 56 i bok 12.</p>${reader}<h2>Agenter</h2>${forms}`,
  );
}
function parse(value?: string) {
  if (value === undefined) return;
  if (typeof value !== 'string') return [{ book: NaN }];
  if (!value.trim()) return [];
  return value.split(',').map((item) => {
    const m = /^(\d+)(?:([/#])(\d+))?$/.exec(item.trim());
    return {
      book: Number(m?.[1]),
      ...(m?.[2] === '/'
        ? { chapter: Number(m[3]) }
        : m?.[2] === '#'
          ? { page: Number(m[3]) }
          : {}),
    };
  });
}
export function formCommand(body: Record<string, string>) {
  const { subject, action, revision, area, keyHash, targets, read } = body;
  const selected = parse(targets);
  return {
    subject,
    action,
    revision: Number(revision),
    area: area || undefined,
    keyHash: keyHash || undefined,
    read: parse(read),
    targets: action === 'reader' || selected?.length ? selected : undefined,
  };
}
