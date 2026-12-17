import test from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../dist/cardengine/games/module.js';
import '../dist/cardengine/games/register-all.js';

const roleOf = (g, id) => String(g.entities.get(1000 + id)?.data.role ?? '');
const aliveOf = (g, id) => !!g.entities.get(1000 + id)?.data.alive;
const find = (g, r) => g.players.find((p) => roleOf(g, p.id) === r);

test('werewolf: 6-seat game includes wolf/wolf/seer/witch/hunter/villager', () => {
  const m = getGame('werewolf');
  const g = m.create(1, 6);
  const roles = g.players.map((p) => roleOf(g, p.id)).sort();
  assert.equal(roles.filter((r) => r === '狼人').length, 2, 'two wolves');
  assert.ok(roles.includes('预言家') && roles.includes('女巫') && roles.includes('猎人') && roles.includes('村民'), 'all roles present');
});

test('werewolf: witch can heal the night kill (undoes it)', () => {
  const m = getGame('werewolf');
  const g = m.create(2, 6);
  const wolf = find(g, '狼人'); const victim = g.players.find((p) => roleOf(g, p.id) !== '狼人');
  const witch = find(g, '女巫');
  m.intent(g, { type: 'kill', target: victim.id }, wolf.id); // phase -> 1
  assert.equal(g.vars.phase, 1);
  // advance seer
  const seer = find(g, '预言家');
  if (seer) m.intent(g, { type: 'check', target: victim.id }, seer.id); else g.vars.phase = 2;
  assert.equal(g.vars.phase, 2, 'now witch phase');
  // witch heals
  assert.equal(g.vars.healPotion, 1);
  m.intent(g, { type: 'heal' }, witch.id);
  assert.equal(g.vars.nightKill, -1, 'night kill healed away');
  assert.equal(g.vars.healPotion, 0, 'heal potion consumed');
});

test('werewolf: witch poison kills a target during the night', () => {
  const m = getGame('werewolf');
  const g = m.create(3, 6);
  const witch = find(g, '女巫');
  const target = g.players.find((p) => roleOf(g, p.id) === '村民');
  g.vars.phase = 2; g.vars.nightKill = -1;
  m.intent(g, { type: 'poison', target: target.id }, witch.id);
  assert.equal(g.vars.poison, target.id, 'poison queued');
  assert.equal(g.vars.poisonPotion, 0, 'poison consumed');
});
