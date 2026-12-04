// Multijoueur NuzLoL via Supabase (base Postgres + temps réel).
// Tables : nuz_groups (un groupe d'amis, son mode, la course ou la run coop) et nuz_players (progression de chaque joueur).
const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');
const EventEmitter = require('events');

const SQL = `-- NuzLoL : à exécuter une seule fois dans Supabase > SQL Editor
create table if not exists public.nuz_groups (
  code text primary key,
  name text not null,
  mode text not null check (mode in ('ladder', 'race', 'coop')),
  owner text,
  race jsonb,
  coop jsonb,
  coop_version integer not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.nuz_players (
  group_code text not null references public.nuz_groups(code) on delete cascade,
  puuid text not null,
  name text,
  icon integer,
  data jsonb,
  updated_at timestamptz not null default now(),
  primary key (group_code, puuid)
);
alter table public.nuz_groups enable row level security;
alter table public.nuz_players enable row level security;
drop policy if exists "nuzlol groups" on public.nuz_groups;
drop policy if exists "nuzlol players" on public.nuz_players;
create policy "nuzlol groups" on public.nuz_groups for all to anon, authenticated using (true) with check (true);
create policy "nuzlol players" on public.nuz_players for all to anon, authenticated using (true) with check (true);
grant select, insert, update, delete on public.nuz_groups, public.nuz_players to anon, authenticated;
do $$ begin
  begin alter publication supabase_realtime add table public.nuz_groups; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.nuz_players; exception when duplicate_object then null; end;
end $$;
`;

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 6 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');
const err = e => new Error(e && e.message ? e.message : String(e));

class Multi extends EventEmitter {
  constructor() {
    super();
    this.sb = null; this.cfg = null; this.group = null; this.players = {};
    this.channel = null; this.live = false; this.error = null;
    this.pending = null; this.timer = null; this.lastSent = '';
  }

  configure(cfg) {
    this.leave();
    this.cfg = cfg && cfg.url && cfg.key ? { url: cfg.url.trim().replace(/\/+$/, ''), key: cfg.key.trim() } : null;
    this.sb = this.cfg ? createClient(this.cfg.url, this.cfg.key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { transport: WebSocket }
    }) : null;
    this.error = null;
    this.emit('change');
  }

  async test() {
    if (!this.sb) throw new Error('Supabase non configuré');
    const { error } = await this.sb.from('nuz_groups').select('code').limit(1);
    if (error) throw new Error(/relation|does not exist|schema cache/i.test(error.message)
      ? "Les tables NuzLoL n'existent pas encore : exécute le script SQL dans Supabase." : error.message);
  }

  async createGroup({ name, mode, owner }) {
    for (let i = 0; i < 4; i++) {
      const code = genCode();
      const { data, error } = await this.sb.from('nuz_groups').insert({ code, name, mode, owner }).select().single();
      if (!error) return data;
      if (!/duplicate/i.test(error.message)) throw err(error);
    }
    throw new Error('Impossible de créer le groupe');
  }

  async fetchGroup(code) {
    const { data, error } = await this.sb.from('nuz_groups').select('*').eq('code', code).maybeSingle();
    if (error) throw err(error);
    if (!data) throw new Error('Groupe introuvable : vérifie le code.');
    return data;
  }

  async join(code) {
    if (!this.sb) throw new Error('Supabase non configuré');
    code = String(code).trim().toUpperCase();
    const g = await this.fetchGroup(code);
    this.leave();
    this.group = g;
    const { data, error } = await this.sb.from('nuz_players').select('*').eq('group_code', code);
    if (error) throw err(error);
    this.players = Object.fromEntries((data || []).map(p => [p.puuid, p]));
    this.lastSent = '';
    this.subscribe();
    this.emit('group', g);
    this.emit('change');
    return g;
  }

  subscribe() {
    const code = this.group.code;
    this.channel = this.sb.channel('nuzlol-' + code)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'nuz_players', filter: `group_code=eq.${code}` }, p => {
        if (p.eventType === 'DELETE') delete this.players[p.old.puuid];
        else this.players[p.new.puuid] = p.new;
        this.emit('change');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'nuz_groups', filter: `code=eq.${code}` }, p => {
        if (p.eventType === 'DELETE') { this.leave(); this.error = 'Le groupe a été supprimé.'; }
        else { this.group = p.new; this.emit('group', p.new); }
        this.emit('change');
      })
      .subscribe(status => {
        this.live = status === 'SUBSCRIBED';
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') this.error = 'Temps réel indisponible (vérifie le script SQL).';
        else if (this.live) this.error = null;
        this.emit('change');
      });
  }

  leave() {
    if (this.channel && this.sb) { try { this.sb.removeChannel(this.channel); } catch {} }
    this.channel = null; this.group = null; this.players = {}; this.live = false;
    clearTimeout(this.timer); this.timer = null; this.pending = null;
  }

  // Publie ma progression (regroupée : au plus une écriture toutes les 2 s)
  publish(row) {
    if (!this.sb || !this.group || !row) return;
    const key = JSON.stringify(row);
    if (key === this.lastSent && !row.heartbeat) return;
    this.pending = row;
    if (this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      const r = this.pending; this.pending = null;
      if (!r || !this.group) return;
      const { heartbeat, ...clean } = r;
      this.lastSent = JSON.stringify({ ...clean });
      const { error } = await this.sb.from('nuz_players').upsert({
        group_code: this.group.code, puuid: clean.puuid, name: clean.name, icon: clean.icon,
        data: clean.data, updated_at: new Date().toISOString()
      });
      if (error) { this.error = error.message; this.lastSent = ''; this.emit('change'); }
    }, 2000);
  }

  async removeMe(puuid) {
    if (this.sb && this.group && puuid) await this.sb.from('nuz_players').delete().eq('group_code', this.group.code).eq('puuid', puuid);
  }

  async updateGroup(patch) {
    const { data, error } = await this.sb.from('nuz_groups').update(patch).eq('code', this.group.code).select().single();
    if (error) throw err(error);
    this.group = data; this.emit('group', data); this.emit('change');
    return data;
  }

  // Modifie la run coop avec contrôle de version (si deux amis écrivent en même temps, on réessaie).
  async mutateCoop(fn) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const g = await this.fetchGroup(this.group.code);
      const coop = g.coop ? JSON.parse(JSON.stringify(g.coop)) : null;
      const out = await fn(coop);
      const next = out === undefined ? coop : out;
      const { data, error } = await this.sb.from('nuz_groups')
        .update({ coop: next, coop_version: g.coop_version + 1 })
        .eq('code', g.code).eq('coop_version', g.coop_version).select();
      if (error) throw err(error);
      if (data && data.length) { this.group = data[0]; this.emit('group', data[0]); this.emit('change'); return data[0].coop; }
      await new Promise(r => setTimeout(r, 150 + Math.random() * 300));
    }
    throw new Error('Conflit de synchronisation, réessaie.');
  }

  snapshot() {
    return {
      configured: !!this.sb, url: this.cfg ? this.cfg.url : '', live: this.live, error: this.error,
      group: this.group, players: Object.values(this.players)
    };
  }
}

Multi.SQL = SQL;
module.exports = Multi;
