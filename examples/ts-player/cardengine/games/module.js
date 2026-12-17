const registry = new Map();
export function registerGame(m) { registry.set(m.id, m); }
export function getGame(id) { return registry.get(id); }
export function unregisterGame(id) { registry.delete(id); }
export function listGames() {
    return [...registry.values()].map((m) => ({ id: m.id, title: m.title, minSeats: m.minSeats, maxSeats: m.maxSeats }));
}
//# sourceMappingURL=module.js.map