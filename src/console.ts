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
  const nativeLabel = 'Lesekontoens rettigheter i BookStack';
  const profiles = view.provision
    ? `<h2>Nøkkelregister</h2>
    <p>Vil du dele én lesernøkkel? Åpne <strong>${esc(view.profiles.find((p) => p.id === 'agent-leser')?.label ?? 'Felles håndbøker')}</strong> (agent-leser) nedenfor. Registrer tokenet én gang, huk av agentene og bekreft tildelingene.</p>
    <p>Velg «Ny nøkkelprofil» bare når du har en annen BookStack-konto. Hver agent som skriver trenger egen konto og nøkkel.</p>
    <details><summary>Ny nøkkelprofil</summary>${start('machines')}${hidden('revision', 0)}
    <label>Navn<input name="label" required maxlength="100"></label>
    <label>Profil-ID<input name="profile" required pattern="agent-[a-z0-9](?:[a-z0-9]|-){0,55}" placeholder="agent-eksempel"></label>
    <label>Tilgang<select name="mode"><option value="reader">Lesing</option><option value="writer">Lesing og skriving for én maskin</option></select></label>
    <label>Bøker og kapitler (valgfritt)<input name="targets"></label>${hidden('enabled', 'yes')}
    <small>Du kan la feltet stå tomt. Ved registrering av en lesernøkkel kan du velge å bruke rettighetene i BookStack. Skriving krever et angitt område.</small>
    <button name="action" value="profile">Opprett profil</button></form></details>` +
      view.profiles
        .map((p) => {
          const fields = hidden('profile', p.id) + hidden('revision', p.revision);
          const begin = start('machines') + fields + hidden('action', 'key_preview');
          const status = !p.connection.connected
            ? 'Mangler token'
            : !p.enabled
              ? 'Deaktivert'
              : !p.active
                ? 'Mangler område'
                : !p.members.length
                  ? 'Klar for tildeling'
                  : 'Aktiv';
          const names = p.members
            .map((subject) => esc(view.agents.find((a) => a.subject === subject)?.label ?? subject))
            .join(', ');
          const choices = view.agents
            .filter((a) => a.profileEligible || p.members.includes(a.subject))
            .map(
              (a) =>
                `<label class="choice"><input type="checkbox" name="members" value="${esc(a.subject)}" ${p.members.includes(a.subject) ? 'checked' : ''}> ${esc(a.label ?? a.subject)} ${a.revoked ? '· tilbakekalt' : ''}<small>${esc(a.subject)}</small></label>`,
            )
            .join('');
          return `<details id="${esc(p.id)}"><summary>${esc(p.label)} · ${p.mode === 'reader' ? 'Lesing' : 'Skriving'} · ${status} · ${p.members.length} tildelt</summary>
      <p>BookStack-konto <strong>${esc(p.account ?? 'Ikke registrert')}</strong> ${p.accountId ? '#' + p.accountId : ''}<br>
      Profil ${esc(p.id)} · revisjon ${p.revision}<br>Godkjent ramme · ${p.nativeRead ? nativeLabel : esc(format(p.ceiling ?? [])) || 'Ikke angitt'}<br>
      Tildelt · ${names || 'Ingen'}</p>
      ${p.owner ? '<p>Fast eier · ' + esc(p.owner) + '</p>' : ''}
      ${p.connection.connected ? begin + '<fieldset><legend>Maskintilganger</legend><div class="choices">' + choices + '</div></fieldset><button name="intent" value="assign">Vis endringer i tildelingene</button></form>' : ''}
      <details><summary>Navn og omfang</summary>${start('machines')}${fields}<label>Navn<input name="label" required value="${esc(p.label)}"></label>
      <label>Bøker og kapitler (valgfritt)<input name="targets" value="${esc(format(p.targets))}"></label>
      <small>${p.nativeRead ? 'Tomt felt gir lesing av alt kontoen kan lese i BookStack. Angi ID-er for å begrense tilgangen.' : 'Tomt felt gir ingen dokumenttilgang før et område eller lesekontoens rettigheter er godkjent.'}</small>
      <label><input type="checkbox" name="enabled" value="yes" ${p.enabled ? 'checked' : ''}> Aktivert</label>
      <button name="action" value="profile">Lagre profil</button></form></details>
      ${view.delegated ? '' : begin + (p.connection.connected ? '<button name="intent" value="rotate">Vis berørte før rotasjon</button> <button class="danger" name="intent" value="remove">Vis berørte før fjerning</button>' : '<button name="intent" value="register">Registrer eksisterende token</button>') + '</form>'}</details>`;
        })
        .join('')
    : '';
  const reader =
    view.provision && view.agents.some((a) => a.flexible && !a.profiles)
      ? start('machines') +
        hidden('revision', view.sharedRevision) +
        `<label>Felles leserolle for eldre enkeltkontoer<input name="targets" value="${esc(format(view.reader))}"></label><button name="action" value="reader">Lagre felles lesetilgang</button></form>`
      : '';
  const forms = view.agents
    .map((a) => {
      const form =
        start('machines') + hidden('subject', a.subject) + hidden('revision', a.revision);
      if (a.profiles && view.provision) {
        const pin =
          '<label>SHA-256 fra LiteLLM for ny nøkkel<input name="keyHash" required pattern="[0-9a-f]{64}" autocomplete="off"></label>';
        return `<details><summary>${esc(a.label ?? a.subject)} · ${a.revoked ? 'Tilbakekalt' : a.active ? 'Aktiv' : 'Venter på profil'} · ${esc(a.role)}</summary>
        <p>${esc(a.subject)} · revisjon ${a.revision} · utløper ${esc(a.expiresAt)}</p>
        <p>Lesing · ${a.effective.nativeRead ? nativeLabel : esc(format(a.effective.read)) || 'Ingen'}<br>Skriving · ${esc(format(a.effective.write)) || 'Ingen'}</p>
        <p>Nøkler · ${esc(a.profiles.join(', ')) || 'Ingen'}. Endre tildelingene i nøkkelregisteret.</p>
        ${a.revoked ? form + pin + '<button name="action" value="bind">Gjenåpne med ny nøkkel</button></form>' : form + pin + '<button name="action" value="rotate">Roter binding</button></form>' + form + '<button class="danger" name="action" value="revoke">Tilbakekall tilgang</button></form>'}</details>`;
      }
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
  <p>Lesing · ${a.effective.nativeRead ? nativeLabel : esc(format(a.effective.read)) || 'Ingen'}<br>Skriving · ${esc(format(a.effective.write)) || 'Ingen'}</p>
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
 <p class="notice">Bruk et API-token fra en avgrenset BookStack-konto. Legg det kun inn i skjemaet for tokenregistrering. Legg aldri inn en rå LiteLLM-nøkkel.</p>
 <details><summary>Valgfri avgrensning til bøker og kapitler</summary><p>Bruk kommaseparerte ID-er. 12 betyr hele bok 12, 12/34 betyr kapittel 34 i bok 12 og 12#56 betyr kun lesing av side 56 i bok 12.</p></details>${profiles}${reader}<h2>Agenter</h2>${forms}`,
  );
}
export function parseScopes(value?: string) {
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
  const selected = parseScopes(targets);
  if (action === 'profile')
    return {
      action,
      profile: body.profile,
      revision: Number(revision),
      label: body.label,
      mode: body.mode,
      targets: selected,
      enabled: body.enabled === 'yes',
    };
  if (action === 'key_preview')
    return {
      action,
      profile: body.profile,
      revision: Number(revision),
      intent: body.intent,
      members: body.intent === 'assign' ? (body.members ? [body.members].flat() : []) : undefined,
    };
  if (action === 'key_apply') return { action, confirmation: body.confirmation };
  return {
    subject,
    action,
    revision: Number(revision),
    area: area || undefined,
    keyHash: keyHash || undefined,
    read: parseScopes(read),
    targets: action === 'reader' || selected?.length ? selected : undefined,
  };
}

export function previewPage(
  plan: import('./profiles.js').Preview,
  p: import('./profiles.js').Catalog[number],
  csrf: string,
) {
  const items = (values: string[]) =>
    values.length
      ? '<ul>' + values.map((v) => '<li>' + esc(v) + '</li>').join('') + '</ul>'
      : '<p>Ingen</p>';
  const native = plan.intent === 'register' || plan.intent === 'rotate';
  const title = {
    register: 'Registrer token',
    rotate: 'Roter nøkkel',
    assign: 'Kontroller tildelinger',
    remove: 'Fjern nøkkel',
  }[plan.intent];
  return page(
    title,
    `<a href="/setup/machines">Avbryt og gå tilbake</a>
  <h2>${esc(p.label)} · ${esc(p.id)}</h2><p>${esc(p.account ?? 'Konto må bekreftes')} · ${p.mode === 'writer' ? 'Skriving for én maskin' : 'Lesing'} · ${esc(format(p.targets)) || (p.nativeRead ? 'Lesekontoens rettigheter i BookStack' : 'Ingen bøker eller kapitler angitt')}</p>
  ${plan.intent === 'assign' ? '<h3>Legges til</h3>' + items(plan.added) + '<h3>Fjernes</h3>' + items(plan.removed) + '<h3>Tildelt etter lagring</h3>' + items(plan.members) : '<h3>Berørte maskiner</h3>' + items(plan.affected)}
  ${plan.intent === 'remove' ? '<p class="notice">Dette fjerner nøkkelen og alle dens tildelinger fra MCP. Tilbakekall også tokenet i BookStack. Profilen beholdes deaktivert.</p>' : ''}
  <form method="post" action="/setup/${native ? 'profile-token' : 'machines'}">
  <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="confirmation" value="${esc(plan.confirmation)}">
  ${
    native
      ? `<p>Kontroller kontoen og rettighetene manuelt. API-testen bekrefter bare API-tilgang. Rammen må dekke det aktive området.</p>
  <label>BookStack-konto<input name="account" required value="${esc(p.account ?? '')}"></label>
  <label>Bruker-ID i BookStack<input name="accountId" type="number" min="1" required value="${p.accountId ?? ''}" ${p.accountId ? 'readonly' : ''}></label>
  ${p.mode === 'reader' ? '<label><input type="checkbox" name="nativeRead" value="yes"> Bruk lesekontoens rettigheter i BookStack</label><small>La «Godkjent ramme» stå tomt når du velger dette. Uten angitte bøker og kapitler kan valgte agenter lese alt denne kontoen kan lese, også etter senere rettighetsendringer i BookStack. Dette gir aldri skrivetilgang.</small>' : ''}
  <label>Godkjent ramme${p.mode === 'reader' ? ' (valgfritt ved bruk av BookStack-rettigheter)' : ''}<input name="ceiling" ${p.mode === 'writer' ? 'required' : ''} value="${esc(format(p.ceiling ?? p.targets))}"></label>
  <label>Token ID<input type="password" name="tokenId" required autocomplete="off"></label>
  <label>Token Secret<input type="password" name="tokenSecret" required autocomplete="new-password"></label>
  <label><input type="checkbox" required name="dedicated" value="yes"> Jeg har kontrollert eier, utløp og avgrenset tilgang uten administrasjon, sletting eller bred Viewer-rolle. Hver skriver har egen konto.</label>
  <button>Bekreft og lagre kryptert</button>`
      : `<button name="action" value="key_apply" class="${plan.intent === 'remove' ? 'danger' : ''}">${plan.intent === 'remove' ? 'Bekreft fjerning' : 'Lagre alle tildelinger'}</button>`
  }
  </form>`,
  );
}
