// The Sites page: logging in, teams, and a live picture of every building with its
// problems pinned on it.
import { MAPS, N, makeWorld } from './world.js';
import { Swarm, runToEnd } from './swarm.js';
import { MapView, ICONS, still } from './render.js';
import { packMap, unpackMap, planOf, worldOf, changes, sameProblem } from './plans.js';
import { Cloud, Example, ROLES, canEdit } from './store.js';
import { valueOf } from './mapping.js';

export const el = (tag, props = {}, ...children) => {
  const { data, aria, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  for (const [k, v] of Object.entries(data ?? {})) e.dataset[k] = v;
  for (const [k, v] of Object.entries(aria ?? {})) e.setAttribute('aria-' + k, v);
  e.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return e;
};
export function icon(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'mark');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[type]); svg.append(path);
  return svg;
}
export const levelOf = (score) => (score >= 80 ? ['Fix first', 'first'] : score >= 60 ? ['Fix soon', 'soon'] : ['Keep an eye on it', 'eye']);
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// What one finished run looks like when it is saved.
export function recordOf(swarm, naming) {
  return {
    inspection: {
      seconds: swarm.time, explored: swarm.explored, robots: swarm.robots.length, metres: swarm.metres,
      map: packMap((c) => valueOf(swarm.teamMap[c])),
    },
    findings: swarm.findings.map((f) => ({
      type: f.type, ...naming(f), x: f.x, y: f.y, score: f.score, sure: f.sure,
      width: f.width ?? null, seen_by_ai: !!f.real, photo: f.photo ?? null,
    })),
  };
}

export function setUpSites({ box, naming, currentWorld, onInspect }) {
  const cloud = new Cloud();
  let store = cloud, me = null, teams = [], team = null, sites = [], site = null, shown = 0, picked = null, message = '', busy = false;

  cloud.onRecovery = () => render(passwordForm());

  // Runs something, shows what went wrong in plain words, and redraws.
  async function act(work, done = '') {
    if (busy) return;
    busy = true; message = ''; box.classList.add('busy');
    try { await work(); message = done; } catch (e) { message = e.message; }
    busy = false; box.classList.remove('busy');
    draw();
  }

  async function load() {
    me = await store.user();
    if (!me) return;
    teams = await store.teams();
    team = teams.find((t) => t.id === team?.id) ?? teams[0] ?? null;
    sites = team ? await store.sites(team.id) : [];
    site = sites.find((s) => s.id === site?.id) ?? null;
  }

  function render(...parts) {
    box.replaceChildren(...parts.filter(Boolean));
    const note = el('p', { className: 'message', textContent: message });
    note.setAttribute('role', 'status');
    if (message) box.prepend(note);
  }

  function draw() {
    if (!me) return render(welcome());
    if (!team) return render(bar(), firstTeam());
    if (site) return render(bar(), sitePage());
    render(bar(), sitesPage());
  }

  // ---- logging in --------------------------------------------------------------------

  let creating = false;
  function welcome() {
    const name = el('input', { id: 'accName', autocomplete: 'name', maxLength: 80, required: true });
    const email = el('input', { id: 'accEmail', type: 'email', autocomplete: 'email', required: true });
    const password = el('input', { id: 'accPassword', type: 'password', autocomplete: creating ? 'new-password' : 'current-password', minLength: creating ? 10 : 1, required: true });
    const form = el('form', { className: 'form' },
      creating && field('Your name', name), field('Email', email),
      field(creating ? 'Password, 10 characters or more' : 'Password', password),
      el('button', { className: 'big', textContent: creating ? 'Create my account' : 'Log in' }),
      el('div', { className: 'go' },
        el('button', { type: 'button', textContent: creating ? 'I have an account' : 'Create an account', onclick: () => { creating = !creating; message = ''; draw(); } }),
        !creating && el('button', { type: 'button', textContent: 'Forgot password', onclick: () => {
          if (!email.reportValidity()) return;
          act(() => cloud.forgot(email.value), 'If that email has an account, a link to set a new password is on its way.');
        } })));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (creating) act(async () => {
        const result = await cloud.signUp(name.value.trim(), email.value, password.value);
        if (result === 'in') await load(); else { creating = false; throw new Error('Almost there. Open the link we sent to your email, then log in here.'); }
      });
      else act(async () => { await cloud.signIn(email.value, password.value); await load(); });
    });
    return el('div', { className: 'welcome' },
      el('div', {}, el('h2', { textContent: creating ? 'Create an account' : 'Log in to your sites' }), form),
      el('div', { className: 'safe' },
        el('img', { src: 'assets/safety-lock.svg', alt: 'A robot guarding a locked map', width: 386, height: 300 }),
        el('h3', { textContent: 'Your buildings stay yours' }),
        el('ul', {}, ...['Only people in your team can see your sites. The database itself checks this.',
          'Camera pictures stay on your device. A crack photo is saved only when you save an inspection that has one.',
          'Download everything or delete your account whenever you like.'].map((t) => el('li', { textContent: t }))),
        el('button', { className: 'big', textContent: 'Look around an example company', onclick: () => act(openExample) }),
        el('p', { className: 'note', textContent: 'No account needed. It is made up and stays in this browser.' })));
  }
  const field = (label, input) => el('label', { className: 'field' }, label, input);

  function passwordForm() {
    const password = el('input', { id: 'newPassword', type: 'password', autocomplete: 'new-password', minLength: 10, required: true });
    const form = el('form', { className: 'form' }, el('h2', { textContent: 'Choose a new password' }), field('New password, 10 characters or more', password), el('button', { className: 'big', textContent: 'Save password' }));
    form.addEventListener('submit', (e) => { e.preventDefault(); act(async () => { await cloud.newPassword(password.value); await load(); }, 'Your new password is saved.'); });
    return form;
  }

  // Three monthly inspections of two made-up sites, run by the real simulation.
  async function openExample() {
    store = new Example();
    if (!store.data.sites.length) {
      for (const [name, kind, seed, fixAt] of [['Main warehouse', 'warehouse', 1, 1], ['Head office', 'offices', 3, 0]]) {
        const { id } = await store.addSite('example', name, { kind, seed });
        const place = store.data.sites.at(-1);
        for (let visit = 0; visit < 3; visit++) {
          render(el('p', { className: 'message', textContent: `Preparing the example: ${name}, inspection ${visit + 1} of 3` }));
          await new Promise((r) => setTimeout(r, 20));
          const { inspection, findings } = inspectQuietly(place, seed);
          const when = new Date(); when.setMonth(when.getMonth() - (2 - visit));
          await store.saveInspection('example', id, inspection, findings, when);
          if (visit === fixAt) for (const f of place.inspections.at(-1).findings.filter((x) => x.type === 'blocked' || x.type === 'safety').slice(0, 2)) f.fixed_at = when.toISOString();
        }
      }
      store.keep();
    }
    await load();
  }
  function inspectQuietly(place, seed) {
    return recordOf(runToEnd(new Swarm(nextWorld(place), { robots: 20, seed }), 300), naming);
  }

  // ---- teams -----------------------------------------------------------------------------

  let panel = null;
  function bar() {
    const choose = el('select', { aria: { label: 'Team' }, onchange: (e) => { team = teams.find((t) => t.id === e.target.value); site = null; panel = null; act(load); } },
      ...teams.map((t) => el('option', { value: t.id, textContent: t.name, selected: t.id === team?.id })));
    const open = (which) => { panel = panel === which ? null : which; draw(); };
    return el('div', {},
      el('div', { className: 'teambar' },
        team && (teams.length > 1 ? choose : el('b', { textContent: team.name })),
        team && el('span', { textContent: ROLES[team.role].split(':')[0] }),
        el('i'),
        team && el('button', { textContent: 'People', aria: { pressed: panel === 'people' }, onclick: () => open('people') }),
        el('button', { textContent: 'Privacy', aria: { pressed: panel === 'privacy' }, onclick: () => open('privacy') }),
        el('button', { textContent: store.live ? 'Log out' : 'Leave example', onclick: () => act(async () => {
          if (store.live) await store.signOut();
          store = cloud; me = team = site = panel = null; teams = []; sites = [];
          if (!store.api) return;
          await load();
        }) })),
      panel === 'people' && team && peoplePanel(), panel === 'privacy' && privacyPanel());
  }

  function firstTeam() {
    const name = el('input', { id: 'teamName', required: true, maxLength: 80, placeholder: 'Company or team name' });
    const code = el('input', { id: 'joinCode', required: true, placeholder: 'Invite code' });
    const a = el('form', { className: 'form' }, el('h2', { textContent: 'Start a team' }), field('Name', name), el('button', { className: 'big', textContent: 'Create team' }));
    const b = el('form', { className: 'form' }, el('h2', { textContent: 'Join a team' }), field('Code from your admin', code), el('button', { className: 'big', textContent: 'Join' }));
    a.addEventListener('submit', (e) => { e.preventDefault(); act(async () => { await store.createTeam(name.value); await load(); }); });
    b.addEventListener('submit', (e) => { e.preventDefault(); act(async () => { await store.joinTeam(code.value); await load(); }); });
    return el('div', { className: 'two' }, a, b);
  }

  function peoplePanel() {
    const list = el('div', { className: 'panel' }, el('h3', { textContent: 'People' }), el('p', { className: 'note', textContent: 'Loading' }));
    store.members(team.id).then((people) => {
      const admin = team.role === 'admin' && store.live;
      const role = el('select', { aria: { label: 'Role for the new person' } }, ...Object.keys(ROLES).reverse().map((r) => el('option', { value: r, textContent: r })));
      list.replaceChildren(...[el('h3', { textContent: 'People' }),
        ...people.map((p) => el('div', { className: 'person' }, el('span', { textContent: p.name + (p.id === me.id ? ' (you)' : '') }),
          admin ? el('select', { aria: { label: `Role of ${p.name}` }, onchange: (e) => act(async () => { await store.setRole(team.id, p.id, e.target.value); await load(); }) },
            ...Object.keys(ROLES).map((r) => el('option', { value: r, textContent: r, selected: r === p.role }))) : el('em', { textContent: p.role }),
          store.live && (admin || p.id === me.id) && el('button', { textContent: p.id === me.id ? 'Leave team' : 'Remove', onclick: (e) => sure(e.target, () => act(async () => { await store.removeMember(team.id, p.id); await load(); })) }))),
        el('ul', { className: 'note' }, ...Object.values(ROLES).map((t) => el('li', { textContent: t }))),
        admin && el('div', { className: 'go' }, role, el('button', { textContent: 'Make an invite code', onclick: async (e) => {
          try { const code = await store.invite(team.id, role.value); e.target.replaceWith(el('output', { textContent: code }), el('span', { className: 'note', textContent: 'Works once, for 7 days. Send it to them yourself.' })); }
          catch (error) { message = error.message; draw(); }
        } })),
        !store.live && el('div', { className: 'go' }, el('label', { className: 'pick' }, 'See the example as ', el('select', { onchange: (e) => { store.role = e.target.value; act(load); } },
          ...Object.keys(ROLES).map((r) => el('option', { value: r, textContent: r, selected: r === store.role })))))].filter(Boolean));
    }).catch((e) => list.replaceChildren(el('p', { textContent: e.message })));
    return list;
  }

  function privacyPanel() {
    return el('div', { className: 'panel' }, el('h3', { textContent: 'Your privacy' }),
      el('ul', {}, ...['We keep: your name, your email, your teams, and the inspections you save.',
        'We do not keep: camera video, room scans you did not save, or anything about how you use the app. There is no tracking.',
        'Your password is stored scrambled by the login service. Nobody can read it.'].map((t) => el('li', { textContent: t }))),
      el('div', { className: 'go' },
        el('button', { textContent: 'Copy all my data', onclick: async (e) => {
          const b = e.target;
          try { await navigator.clipboard.writeText(JSON.stringify(await store.everything(), null, 1)); b.textContent = 'Copied'; } catch (x) { b.textContent = x.name === 'NotAllowedError' ? 'Copying is not allowed here' : x.message; }
        } }),
        el('button', { className: 'danger', textContent: store.live ? 'Delete my account' : 'Erase the example', onclick: (e) => sure(e.target, () => act(async () => {
          if (store.live) await store.deleteAccount(); else store.forget();
          store = cloud; me = team = site = panel = null; teams = []; sites = [];
        }, 'Deleted.')) })));
  }

  // Ask once more before something that cannot be undone.
  function sure(button, yes) {
    if (button.dataset.sure) return yes();
    button.dataset.sure = '1';
    const old = button.textContent;
    button.textContent = 'Press again to confirm';
    setTimeout(() => { button.textContent = old; delete button.dataset.sure; }, 4000);
  }

  // ---- all sites ---------------------------------------------------------------------------

  const open = (inspection) => inspection.findings.filter((f) => !f.fixed_at).sort((a, b) => b.score - a.score);
  const fixedSoFar = (place) => place.inspections.flatMap((i) => i.findings.filter((f) => f.fixed_at)).filter((f, _, all) => all.length);
  const nextWorld = (place) => worldOf(place.plan, place.inspections.length, fixedSoFar(place));

  function sitesPage() {
    const urgent = sites.flatMap((s) => (s.inspections.length ? open(s.inspections.at(-1)).filter((f) => f.score >= 80).map((f) => ({ ...f, site: s })) : []));
    return el('div', {},
      el('h2', { textContent: 'Sites' }),
      sites.length > 0 && el('p', { className: 'lead', textContent: urgent.length ? `${urgent.length} problem${urgent.length > 1 ? 's' : ''} to fix first across ${sites.length} site${sites.length > 1 ? 's' : ''}.` : 'Nothing urgent right now.' }),
      el('div', { className: 'sitelist' }, ...sites.map((s) => {
        const last = s.inspections.at(-1), canvas = el('canvas');
        queueMicrotask(() => picture(canvas, last ? unpackMap(last.map) : null, last ? open(last) : []));
        const first = last ? open(last).filter((f) => f.score >= 80).length : 0;
        return el('button', { onclick: () => { site = s; shown = s.inspections.length - 1; picked = null; message = ''; draw(); } }, canvas, el('b', { textContent: s.name }),
          el('span', { textContent: last ? `Last inspected ${day(last.created_at)}` : 'Not inspected yet' }),
          last && el('em', { className: first ? 'first' : '', textContent: first ? `${first} to fix first` : 'Nothing urgent' }));
      })),
      sites.length === 0 && el('p', { className: 'lead', textContent: canEdit(team.role) ? 'No sites yet. Add your first one below.' : 'No sites yet. An inspector or admin can add one.' }),
      canEdit(team.role) && addSite());
  }

  function addSite() {
    const name = el('input', { id: 'siteName', required: true, maxLength: 80, placeholder: 'Main warehouse' });
    const { world, seed } = currentWorld();
    const kind = el('select', { id: 'siteKind' }, ...(world.kind === 'scan' ? [el('option', { value: 'scan', textContent: `${world.name} (the one you scanned)` })] : []),
      ...Object.entries(MAPS).map(([value, text]) => el('option', { value, textContent: `Practice: ${text}` })));
    const form = el('form', { className: 'form wide' }, el('h3', { textContent: 'Add a site' }), field('Name', name), field('Building', kind), el('button', { className: 'big', textContent: 'Add site' }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const plan = kind.value === 'scan' ? planOf(world, seed) : { kind: kind.value, seed: 1 + Math.floor(Math.random() * 9999) };
      act(async () => { const { id } = await store.addSite(team.id, name.value.trim(), plan); await load(); site = sites.find((s) => s.id === id) ?? null; shown = -1; });
    });
    return form;
  }

  function picture(canvas, cells, findings, chosen) {
    const map = new Int32Array(N), full = new Uint8Array(N).fill(1);
    if (cells) map.set(cells);
    const view = new MapView(canvas);
    view.known.fill(1);
    const show = () => view.draw({ map, checked: full, trust: full, robots: [], findings: findings.map((f) => ({ ...f, key: f.id })), focus: chosen, stamp: 1, mode: 'map' }, 1400);
    show();
    return { view, show };
  }

  // ---- one site: the living picture ------------------------------------------------------------

  function sitePage() {
    const visits = site.inspections, now = visits[shown], before = visits[shown - 1];
    const back = el('button', { textContent: 'All sites', onclick: () => { site = null; draw(); } });
    const inspect = canEdit(team.role) && el('button', { className: 'big', textContent: visits.length ? 'Inspect again' : 'Inspect now', onclick: () => onInspect({ site, team, store, world: nextWorld(site), visits: visits.length }) });
    const remove = team.role === 'admin' && el('button', { className: 'danger', textContent: 'Delete site', onclick: (e) => sure(e.target, () => act(async () => { await store.deleteSite(site.id); site = null; await load(); })) });
    if (!now) return el('div', {}, el('div', { className: 'sitehead' }, back, el('h2', { textContent: site.name }), inspect), el('p', { className: 'lead', textContent: 'No inspection yet.' }), remove);

    const { list, gone } = changes(now.findings, before?.findings);
    list.sort((a, b) => !!a.fixed_at - !!b.fixed_at || b.score - a.score);
    const count = (change) => list.filter((f) => f.change === change && !f.fixed_at).length;
    const canvas = el('canvas', { aria: { label: `Map of ${site.name} with its problems` } });
    let screen;
    queueMicrotask(() => { screen = picture(canvas, unpackMap(now.map), list.filter((f) => !f.fixed_at), picked); });
    canvas.addEventListener('click', (e) => {
      const p = screen.view.toCell(e);
      const hit = list.filter((f) => !f.fixed_at).map((f) => [Math.hypot(f.x + 0.5 - p.x, f.y + 0.5 - p.y), f]).sort((a, b) => a[0] - b[0])[0];
      picked = hit && hit[0] < 4 ? hit[1].id : null;
      draw();
      document.getElementById('picked')?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    });
    const dates = el('div', { className: 'dates', role: 'group', aria: { label: 'Inspections' } }, ...visits.map((v, i) =>
      el('button', { textContent: day(v.created_at), aria: { pressed: i === shown }, onclick: () => { shown = i; picked = null; draw(); } })));

    return el('div', {},
      el('div', { className: 'sitehead' }, back, el('h2', { textContent: site.name }), inspect),
      dates,
      el('div', { className: 'twin' },
        el('div', { className: 'stage' }, el('div', { className: 'screen' }, canvas),
          el('p', { className: 'note', textContent: `${now.robots} robots mapped ${Math.round(now.explored * 100)}% in ${Math.round(now.seconds)} seconds. Press a problem on the map to see its story.` })),
        el('div', {},
          before && el('div', { className: 'delta' }, ...[['new', 'New', count('new')], ['worse', 'Got worse', count('worse')], ['same', 'No change', count('same')], ['gone', 'Gone', gone.length]]
            .map(([c, t, n]) => el('div', { className: c }, el('b', { textContent: n }), t))),
          el('ul', { className: 'problems' }, ...list.map((f) => problem(f, visits))))),
      remove);
  }

  function problem(f, visits) {
    const [level, tone] = levelOf(f.score), isPicked = f.id === picked;
    const words = { new: 'New', worse: `Grew ${Math.round(f.grew)} mm since last time`, same: 'No change' }[f.change];
    const item = el('li', { id: isPicked ? 'picked' : '', className: (isPicked ? 'picked ' : '') + (f.fixed_at ? 'fixed' : '') },
      el('button', { className: 'row', aria: { expanded: isPicked }, onclick: () => { picked = isPicked ? null : f.id; draw(); } }, icon(f.type),
        el('span', { textContent: f.title }), el('small', { textContent: f.detail }),
        el('span', { className: 'tags' }, el('em', { className: f.fixed_at ? 'done' : tone, textContent: f.fixed_at ? 'Fixed' : level }), shown > 0 && !f.fixed_at && el('em', { className: f.change, textContent: words }), f.seen_by_ai && el('em', { className: 'ai', textContent: 'Seen by the AI' }))));
    if (!isPicked) return item;
    // The story of this one problem across all inspections.
    const story = visits.slice(0, shown + 1).map((v) => ({ when: v.created_at, f: v.findings.find((x) => sameProblem(x, f)) })).filter((s) => s.f);
    const widest = Math.max(...story.map((s) => s.f.width ?? 0));
    item.append(el('div', { className: 'story' },
      f.photo?.startsWith('data:image/jpeg;base64,') && el('img', { src: f.photo, alt: 'Photo of this crack' }),
      el('p', { textContent: `Risk score ${f.score} of 100. The robots are ${Math.round(f.sure * 100)}% sure.` }),
      widest > 0 ? el('div', { className: 'bars' }, ...story.map((s) => {
        const bar = el('i', { textContent: `${s.f.width} mm` });
        bar.style.width = `${100 * s.f.width / widest}%`;
        return el('div', {}, el('span', { textContent: day(s.when) }), bar);
      })) : el('p', { textContent: `First seen ${day(story[0].when)}.` }),
      canEdit(team.role) && el('button', { textContent: f.fixed_at ? 'Not fixed after all' : 'Mark as fixed', onclick: () => act(async () => { await store.markFixed(f.id, !f.fixed_at); await load(); }) })));
    return item;
  }

  return {
    // Called when the Sites tab opens. A person who is already logged in goes straight in.
    async open(id) {
      if (id) { await act(load); site = sites.find((s) => s.id === id) ?? null; shown = site ? site.inspections.length - 1 : 0; picked = null; }
      else if (!me && remembered()) await act(load);
      draw();
    },
    // Links in our emails come back with a token in the address.
    async start() { if (/access_token|code=|type=recovery/.test(location.hash + location.search)) { await act(load); return true; } return false; },
  };
}
const remembered = () => { try { return Object.keys(localStorage).some((k) => /^sb-.*-auth-token$/.test(k)); } catch { return false; } };
