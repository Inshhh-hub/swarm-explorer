// Where teams, sites and inspections are kept. Two versions with the same functions:
//   Cloud    the real thing: accounts and a secure database (Supabase)
//   Example  a pretend company, kept only in this browser, to look around in
import { CLOUD } from './config.js';

export const ROLES = {
  admin: 'Admin: runs the team and everything in it',
  inspector: 'Inspector: adds sites, inspects, marks as fixed',
  manager: 'Manager: reads the reports',
};
export const canEdit = (role) => role === 'admin' || role === 'inspector';

export class Cloud {
  constructor() { this.live = true; }

  async client() {
    if (this.api) return this.api;
    if (!window.supabase) await new Promise((done, fail) => {
      const script = document.createElement('script');
      script.src = CLOUD.library;
      script.onload = done;
      script.onerror = () => { script.remove(); fail(new Error('Could not reach the login service. Check your connection.')); };
      document.head.append(script);
    });
    this.api = window.supabase.createClient(CLOUD.url, CLOUD.key);
    this.api.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') this.onRecovery?.(); });
    return this.api;
  }
  // Every answer passes through here, so errors always reach the person in plain words.
  async ask(request) {
    let result;
    try { result = await request(await this.client()); } catch (e) { throw friendly(e); }
    if (result.error) throw friendly(result.error);
    return result.data;
  }

  async user() {
    const { session } = await this.ask((c) => c.auth.getSession());
    if (!session) return null;
    const [me] = await this.ask((c) => c.from('profiles').select('name').eq('id', session.user.id));
    return { id: session.user.id, email: session.user.email, name: me?.name ?? 'You' };
  }
  async signUp(name, email, password) {
    const { session } = await this.ask((c) => c.auth.signUp({ email, password, options: { data: { name }, emailRedirectTo: home() } }));
    return session ? 'in' : 'check-email';
  }
  signIn(email, password) { return this.ask((c) => c.auth.signInWithPassword({ email, password })); }
  forgot(email) { return this.ask((c) => c.auth.resetPasswordForEmail(email, { redirectTo: home() })); }
  newPassword(password) { return this.ask((c) => c.auth.updateUser({ password })); }
  signOut() { return this.ask((c) => c.auth.signOut({ scope: 'local' })); }

  async teams() {
    const me = await this.user();
    const rows = await this.ask((c) => c.from('members').select('role, teams(id, name)').eq('user_id', me.id).order('joined_at'));
    return rows.map((r) => ({ ...r.teams, role: r.role }));
  }
  createTeam(name) { return this.ask((c) => c.rpc('create_team', { team_name: name })); }
  joinTeam(code) { return this.ask((c) => c.rpc('join_team', { invite_code: code })); }
  invite(team, role) { return this.ask((c) => c.rpc('make_invite', { team, invite_role: role })); }
  async members(team) {
    const rows = await this.ask((c) => c.from('members').select('user_id, role, profiles(name)').eq('team_id', team).order('joined_at'));
    return rows.map((r) => ({ id: r.user_id, role: r.role, name: r.profiles.name }));
  }
  setRole(team, person, role) { return this.ask((c) => c.rpc('set_role', { team, person, new_role: role })); }
  removeMember(team, person) { return this.ask((c) => c.rpc('remove_member', { team, person })); }

  async sites(team) {
    const rows = await this.ask((c) => c.from('sites')
      .select('id, name, plan, created_at, inspections(id, created_at, seconds, explored, robots, metres, map, created_by, findings(*))')
      .eq('team_id', team).order('created_at').order('created_at', { referencedTable: 'inspections', ascending: false }).limit(24, { referencedTable: 'inspections' }));
    for (const site of rows) site.inspections.reverse();              // oldest first, the latest 24
    return rows;
  }
  addSite(team, name, plan) { return this.ask((c) => c.from('sites').insert({ team_id: team, name, plan }).select('id').single()); }
  deleteSite(id) { return this.ask((c) => c.from('sites').delete().eq('id', id)); }
  async saveInspection(team, site, inspection, findings) {
    const me = await this.user();
    const { id } = await this.ask((c) => c.from('inspections').insert({ ...inspection, team_id: team, site_id: site, created_by: me.id }).select('id').single());
    if (findings.length) await this.ask((c) => c.from('findings').insert(findings.map((f) => ({ ...f, team_id: team, inspection_id: id }))));
  }
  markFixed(id, fixed) { return this.ask((c) => c.from('findings').update({ fixed_at: fixed ? new Date().toISOString() : null }).eq('id', id)); }

  async everything() {
    const teams = await this.teams(), me = await this.user();
    return { account: me, teams: await Promise.all(teams.map(async (t) => ({ ...t, members: await this.members(t.id), sites: await this.sites(t.id) }))) };
  }
  async deleteAccount() {
    await this.ask((c) => c.rpc('delete_my_account'));
    await this.signOut().catch(() => {});
  }
}

const home = () => location.origin + location.pathname;

function friendly(error) {
  const text = error?.message ?? String(error);
  const known = [
    [/invalid login/i, 'That email and password do not match.'],
    [/not confirmed/i, 'Open the link in the email we sent you first, then log in.'],
    [/already registered/i, 'There is already an account with that email. Log in instead.'],
    [/rate limit|too many|only request this after/i, 'Too many tries. Wait a minute and try again.'],
    [/failed to fetch|networkerror|load failed/i, 'Could not reach the login service. In a preview it is switched off, so use the example company there.'],
    [/row-level security|permission denied/i, 'Your role does not allow that.'],
  ].find(([pattern]) => pattern.test(text));
  return new Error(known ? known[1] : text);
}

// ---- the example company -----------------------------------------------------------

const KEY = 'swarm-explorer-example';
export class Example {
  constructor() {
    this.live = false;
    this.role = 'admin';
    try { this.data = JSON.parse(localStorage.getItem(KEY)); } catch { /* not saved */ }
    this.data ??= { sites: [] };
  }
  keep() { try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* full or private: it lasts until the page closes */ } }
  async user() { return { id: 'you', name: 'You', email: 'example only' }; }
  async teams() { return [{ id: 'example', name: 'Example company', role: this.role }]; }
  async members() { return [{ id: 'you', name: 'You', role: this.role }, { id: 'b', name: 'Example inspector', role: 'inspector' }, { id: 'c', name: 'Example manager', role: 'manager' }]; }
  async sites() { return this.data.sites; }
  async addSite(team, name, plan) {
    const site = { id: crypto.randomUUID(), name, plan, created_at: new Date().toISOString(), inspections: [] };
    this.data.sites.push(site); this.keep();
    return { id: site.id };
  }
  async deleteSite(id) { this.data.sites = this.data.sites.filter((s) => s.id !== id); this.keep(); }
  async saveInspection(team, site, inspection, findings, when = new Date()) {
    this.data.sites.find((s) => s.id === site).inspections.push({
      id: crypto.randomUUID(), created_at: when.toISOString(), created_by: 'you', ...inspection,
      findings: findings.map((f) => ({ id: crypto.randomUUID(), fixed_at: null, ...f })),
    });
    this.keep();
  }
  async markFixed(id, fixed) {
    for (const s of this.data.sites) for (const i of s.inspections) for (const f of i.findings) if (f.id === id) f.fixed_at = fixed ? new Date().toISOString() : null;
    this.keep();
  }
  async everything() { return { account: 'example', sites: this.data.sites }; }
  forget() { try { localStorage.removeItem(KEY); } catch { /* nothing kept */ } this.data = { sites: [] }; }
}
