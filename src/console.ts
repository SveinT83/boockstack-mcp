import { type manage, type people, type Scope } from './access.js';
import { escapeHtml as esc, page } from './html.js';

function format(scopes: Scope[]) {
  return scopes
    .map((t) => t.book + (t.chapter ? '/' + t.chapter : t.page ? '#' + t.page : ''))
    .join(', ');
}
function accountFields(account?: string, accountId?: number) {
  return `<div class="pair"><label>BookStack-konto (valgfritt)<input name="account" maxlength="100" autocomplete="off" value="${esc(account ?? '')}"></label>
  <label>Bruker-ID i BookStack (valgfritt)<input name="accountId" type="number" min="1" value="${accountId ?? ''}" ${accountId ? 'readonly' : ''}></label></div>
  <small>Du kan la begge feltene stå tomme. Opplysningene brukes til å kjenne igjen kontoen og oppdage dobbeltregistrering.</small>`;
}
function accountText(p: { account?: string; accountId?: number }) {
  return (
    [p.account, p.accountId ? '#' + p.accountId : undefined].filter(Boolean).join(' ') ||
    'Ikke oppgitt'
  );
}
export function consolePage(
  view: Awaited<ReturnType<typeof manage>>,
  csrf: string,
  users: ReturnType<typeof people>,
  openKey?: string,
  openMachine?: string,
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
  const nativeLabel = 'Kontoens rettigheter i BookStack';
  const registered = view.profiles.filter((p) => p.connection.connected);
  const accessText = (mode: string) => (mode === 'reader' ? 'Kun lesing' : 'Lesing og skriving');
  const statusOf = (p: (typeof registered)[number]) =>
    !p.connection.connected
      ? 'Mangler token'
      : p.expired
        ? 'Utløpt'
        : !p.enabled
          ? 'Deaktivert'
          : !p.active
            ? 'Mangler område'
            : !p.members.length
              ? 'Klar for tildeling'
              : 'Aktiv';
  const expiry = (p: (typeof registered)[number]) =>
    p.expiresOn ? 'Utløper ' + p.expiresOn : 'Ingen utløpsdato oppgitt';
  const profiles = view.provision
    ? `<nav><a href="#keys">Nøkler (${registered.length})</a> · <a href="#machines">Maskinbrukere (${view.agents.length})</a></nav>
    <h2 id="keys">Nøkkelregister</h2>
    <p>Registrer nøkkelen én gang. Etter lagring kan du velge maskiner her eller velge nøkler under <a href="#machines">Maskinbrukere</a>.</p>
    ${
      view.delegated
        ? ''
        : `<details class="newkey" id="new-key" ${!registered.length && !openKey && !openMachine ? 'open' : ''}><summary>Registrer ny nøkkel</summary>
    ${start('profile-token')}${hidden('create', 'yes')}
    <label>Navn på nøkkelen<input name="label" required maxlength="100" placeholder="For eksempel Driftshåndbøker"></label>
    <label>Tilgang<select name="mode"><option value="reader">Kun lesing</option><option value="writer">Lesing og skriving</option></select></label>
    <small>Lesernøkler kan deles. Hver skrivenøkkel og BookStack-konto låses til én maskin. Skriving gir bare tilgang til å opprette og oppdatere sider.</small>
    <label>Bøker og kapitler (valgfritt)<input name="ceiling" placeholder="For eksempel 12, 20/45"></label>
    <label><input type="checkbox" name="native" value="yes"> Bruk BookStack-kontoens rettigheter uten ekstra avgrensning</label>
    <small>Huk av når feltet over er tomt. Valgt tilgang gjelder da overalt der kontoen har rettigheter i BookStack, også etter fremtidige endringer.</small>
    ${accountFields()}
    ${dateInput()}
    <div class="pair"><label>Token ID<input type="password" name="tokenId" required autocomplete="off"></label>
    <label>Token Secret<input type="password" name="tokenSecret" required autocomplete="new-password"></label></div>
    <label><input type="checkbox" required name="dedicated" value="yes"> Jeg har kontrollert kontoen, tokenet og rettighetene i BookStack. Kontoen har ingen administrasjon, sletting eller generell Viewer-rolle.</label>
    <button>Registrer nøkkel og velg maskiner</button></form></details>`
    }` +
      view.profiles
        .map((p) => {
          const fields = hidden('profile', p.id) + hidden('revision', p.revision);
          const begin = start('machines') + fields + hidden('action', 'key_preview');
          const status = statusOf(p);
          const names = p.members
            .map((subject) => esc(view.agents.find((a) => a.subject === subject)?.label ?? subject))
            .join(', ');
          const choices = view.agents
            .filter((a) => a.profileEligible || p.members.includes(a.subject))
            .map(
              (a) =>
                `<label class="choice"><input type="checkbox" name="members" value="${esc(a.subject)}" ${p.members.includes(a.subject) ? 'checked' : p.expired || (p.owner && p.owner !== a.subject) ? 'disabled' : ''}> ${esc(a.label ?? a.subject)} ${a.revoked ? '· tilbakekalt' : ''}<small>${esc(a.subject)}</small></label>`,
            )
            .join('');
          return `<details id="${esc(p.id)}" ${p.id === openKey ? 'open' : ''}><summary>${!p.connection.connected ? 'Utkast · ' : ''}${esc(p.label)} · ${accessText(p.mode)} · ${status} · ${p.members.length} tildelt</summary>
      <p>${expiry(p)}<br>Omfang · ${esc(format(p.targets)) || (p.nativeRead || p.nativeWrite ? nativeLabel : 'Ikke valgt')}</p>
      <p>BookStack-konto <strong>${esc(accountText(p))}</strong><br>
      Profil ${esc(p.id)} · revisjon ${p.revision}<br>Godkjent ramme · ${p.nativeRead || p.nativeWrite ? nativeLabel : esc(format(p.ceiling ?? [])) || 'Ikke angitt'}<br>
      Tildelt · ${names || 'Ingen'}</p>
      ${p.owner ? '<p>Fast eier · ' + esc(p.owner) + '</p>' : ''}
      ${p.connection.connected ? begin + '<fieldset><legend>Hvem kan bruke denne nøkkelen?</legend>' + (p.mode === 'writer' ? '<small>Velg én maskin. Nøkkelen kan senere bare tildeles samme maskin.</small>' : '') + '<div class="choices">' + choices + '</div></fieldset><button name="intent" value="assign">Vis endringer i tildelingene</button></form>' : ''}
      <details><summary>Rediger navn, omfang og utløp</summary>${start('machines')}${fields}<label>Navn<input name="label" required value="${esc(p.label)}"></label>
      <label>Bøker og kapitler (valgfritt)<input name="targets" value="${esc(format(p.targets))}"></label>
      <small>${p.nativeRead || p.nativeWrite ? 'Tomt felt bruker kontoens rettigheter i BookStack for den valgte tilgangen. Angi ID-er for å begrense tilgangen.' : 'Tomt felt gir ingen dokumenttilgang før et område eller kontoens rettigheter er godkjent.'}</small>
      ${!view.delegated && p.connection.connected ? dateInput(p.expiresOn) : ''}
      <label><input type="checkbox" name="enabled" value="yes" ${p.enabled ? 'checked' : ''}> Aktivert</label>
      <button name="action" value="profile">Lagre endringer</button></form></details>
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
        const keyList = registered
          .map((p) => {
            const assigned = p.members.includes(a.subject);
            const unavailable =
              !a.profileEligible || p.expired || (p.owner && p.owner !== a.subject);
            return `<label class="choice"><input type="checkbox" name="keys" value="${esc(p.id)}" ${assigned ? 'checked' : unavailable ? 'disabled' : ''}> ${esc(p.label)} · ${accessText(p.mode)}
          <small>${esc(p.account || p.accountId ? accountText(p) : p.id)} · ${statusOf(p)} · ${expiry(p)}${p.owner && p.owner !== a.subject ? ' · Låst til annen maskin' : ''}</small></label>`;
          })
          .join('');
        const assigned = registered
          .filter((p) => p.members.includes(a.subject))
          .map((p) => esc(p.label) + (p.active ? '' : ' (' + statusOf(p) + ')'))
          .join(', ');
        const assignment = keyList
          ? form +
            hidden('registryRevision', a.registryRevision!) +
            '<fieldset><legend>Velg nøkler for denne maskinen</legend><div class="choices">' +
            keyList +
            '</div></fieldset><button name="action" value="machine_keys_preview">Vis endringer i nøkler</button></form>'
          : '<p>Registrer en nøkkel i nøkkelregisteret først.</p>';
        const pin =
          '<label>SHA-256 fra LiteLLM for ny nøkkel<input name="keyHash" required pattern="[0-9a-f]{64}" autocomplete="off"></label>';
        return `<details id="machine-${esc(a.subject)}" ${openMachine === a.subject ? 'open' : ''}><summary>${esc(a.label ?? a.subject)} · ${a.revoked ? 'Tilbakekalt' : a.active ? 'Aktiv' : 'Venter på profil'} · ${a.profiles.length} tildelt</summary>
        <p>${esc(a.subject)} · revisjon ${a.revision} · utløper ${esc(a.expiresAt)}</p>
        <p>Lesing · ${a.effective.nativeRead ? nativeLabel : esc(format(a.effective.read)) || 'Ingen'}<br>Skriving · ${a.effective.nativeWrite ? nativeLabel : esc(format(a.effective.write)) || 'Ingen'}</p>
        <p>Tildelte nøkler · ${assigned || 'Ingen'}</p>${assignment}
        <details><summary>LiteLLM-identitet og tilbakekalling</summary>
        ${a.revoked ? form + pin + '<button name="action" value="bind">Gjenåpne med ny nøkkel</button></form>' : form + pin + '<button name="action" value="rotate">Roter binding</button></form>' + form + '<button class="danger" name="action" value="revoke">Tilbakekall tilgang</button></form>'}</details></details>`;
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
  <p>Lesing · ${a.effective.nativeRead ? nativeLabel : esc(format(a.effective.read)) || 'Ingen'}<br>Skriving · ${a.effective.nativeWrite ? nativeLabel : esc(format(a.effective.write)) || 'Ingen'}</p>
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
 <details><summary>Valgfri avgrensning til bøker og kapitler</summary><p>Bruk kommaseparerte ID-er. 12 betyr hele bok 12, 12/34 betyr kapittel 34 i bok 12 og 12#56 betyr kun lesing av side 56 i bok 12.</p></details>${profiles}${reader}<h2 id="machines">Maskinbrukere</h2><p>Åpne en maskin for å se og endre tilgangen. Eldre, separate bindinger som CEO beholdes utenfor nøkkelregisteret.</p>${forms}`,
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
      expiresOn: body.expiresOn === undefined ? undefined : body.expiresOn || null,
      targets: selected,
      enabled: body.enabled === 'yes',
    };
  if (action === 'machine_keys_preview')
    return {
      action,
      subject,
      revision: Number(revision),
      registryRevision: body.registryRevision,
      keys: body.keys ? [body.keys].flat() : [],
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

function dateInput(date?: string) {
  return `<label>Utløpsdato i BookStack (valgfritt)<input name="expiresOn" type="date" value="${esc(date ?? '')}"></label><small>MCP stopper nye kall fra kl. 00.00 norsk tid på datoen. BookStack kan avvise tokenet tidligere.</small>`;
}
export function previewPage(
  plan: import('./profiles.js').Preview,
  profiles: import('./profiles.js').Catalog,
  csrf: string,
  names: Map<string, string>,
) {
  const p = profiles[0]!;
  const byMachine = plan.intent === 'machine';
  const titleFor = (v: string) =>
    byMachine ? profiles.find((item) => item.id === v)?.label : names.get(v);
  const items = (values: string[]) =>
    values.length
      ? '<ul>' +
        values
          .map(
            (v) => '<li>' + esc(titleFor(v) ?? v) + (titleFor(v) ? ' · ' + esc(v) : '') + '</li>',
          )
          .join('') +
        '</ul>'
      : '<p>Ingen</p>';
  const native = plan.intent === 'register' || plan.intent === 'rotate';
  const title = {
    machine: 'Kontroller nøkler for maskinen',
    register: 'Registrer token',
    rotate: 'Roter nøkkel',
    assign: 'Kontroller tildelinger',
    remove: 'Fjern nøkkel',
  }[plan.intent];
  return page(
    title,
    `<a href="/setup/machines">Avbryt og gå tilbake</a>
  ${byMachine ? '<h2>' + esc(names.get(plan.profile) ?? plan.profile) + '</h2><p>' + esc(plan.profile) + '</p>' : `<h2>${esc(p.label)} · ${esc(p.id)}</h2><p>BookStack-konto · ${esc(accountText(p))} · ${p.mode === 'writer' ? 'Skriving for én maskin' : 'Lesing'} · ${esc(format(p.targets)) || (p.nativeRead ? 'Lesekontoens rettigheter i BookStack' : p.nativeWrite ? 'Kontoens rettigheter i BookStack' : 'Ingen bøker eller kapitler angitt')}</p>`}
  ${byMachine || plan.intent === 'assign' ? '<h3>Legges til</h3>' + items(plan.added) + '<h3>Fjernes</h3>' + items(plan.removed) + '<h3>Tildelt etter lagring</h3>' + items(plan.members) : '<h3>Berørte maskiner</h3>' + items(plan.affected)}
  ${plan.intent === 'remove' ? '<p class="notice">Dette fjerner nøkkelen og alle dens tildelinger fra MCP. Tilbakekall også tokenet i BookStack. Profilen beholdes deaktivert.</p>' : ''}
  <form method="post" action="/setup/${native ? 'profile-token' : 'machines'}">
  <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="confirmation" value="${esc(plan.confirmation)}">
  ${
    native
      ? `<p>Kontroller kontoen og rettighetene manuelt. API-testen bekrefter bare API-tilgang. Rammen må dekke det aktive området.</p>
  ${accountFields(p.account, p.accountId)}
  ${p.mode === 'reader' ? '<label><input type="checkbox" name="nativeRead" value="yes"> Bruk lesekontoens rettigheter i BookStack</label><small>La «Godkjent ramme» stå tomt når du velger dette. Uten angitte bøker og kapitler kan valgte agenter lese alt denne kontoen kan lese, også etter senere rettighetsendringer i BookStack. Dette gir aldri skrivetilgang.</small>' : '<label><input type="checkbox" name="nativeWrite" value="yes"> Bruk kontoens lese- og skriverettigheter i BookStack med tom ramme. Kun oppretting og oppdatering av sider er tillatt.</label>'}
  ${dateInput(plan.intent === 'rotate' ? undefined : p.expiresOn)}
  <label>Godkjent ramme (valgfritt ved bruk av BookStack-rettigheter)<input name="ceiling"  value="${esc(format(p.ceiling ?? p.targets))}"></label>
  <label>Token ID<input type="password" name="tokenId" required autocomplete="off"></label>
  <label>Token Secret<input type="password" name="tokenSecret" required autocomplete="new-password"></label>
  <label><input type="checkbox" required name="dedicated" value="yes"> Jeg har kontrollert eier, utløp og avgrenset tilgang uten administrasjon, sletting eller bred Viewer-rolle. Hver skriver har egen konto.</label>
  <button>Bekreft og lagre kryptert</button>`
      : `<button name="action" value="key_apply" class="${plan.intent === 'remove' ? 'danger' : ''}">${plan.intent === 'remove' ? 'Bekreft fjerning' : 'Lagre alle tildelinger'}</button>`
  }
  </form>`,
  );
}
