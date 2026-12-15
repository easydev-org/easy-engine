// Remappable key bindings: map physical keys (KeyboardEvent.key values) to named actions. Actions are
// what games query (input.action('left')), so players can remap keys without touching game code. The
// binding table is pure data and fully testable. Defaults cover the platformer/card conventions.
/** Default action -> keys map (each action may have multiple keys). */
export const DEFAULT_BINDINGS = {
    left: ['ArrowLeft', 'a', 'A'],
    right: ['ArrowRight', 'd', 'D'],
    up: ['ArrowUp', 'w', 'W'],
    down: ['ArrowDown', 's', 'S'],
    action: [' ', 'Enter'],
    cancel: ['Escape'],
    // wasd "action" alternative
    confirm: ['Enter'],
};
export class KeyBindings {
    /** action -> set of keys */
    map = new Map();
    constructor(bindings = DEFAULT_BINDINGS) {
        for (const [action, keys] of Object.entries(bindings))
            this.map.set(action, new Set(keys));
    }
    /** Keys currently bound to an action (copy). */
    keysFor(action) { return [...(this.map.get(action) ?? [])]; }
    /** All actions. */
    actions() { return [...this.map.keys()]; }
    /** Which action does a physical key trigger (first match), or undefined. */
    actionFor(key) {
        for (const [action, keys] of this.map)
            if (keys.has(key))
                return action;
        return undefined;
    }
    /** Bind an extra key to an action (keeps existing keys). */
    addKey(action, key) {
        if (!this.map.has(action))
            this.map.set(action, new Set());
        this.map.get(action).add(key);
    }
    /** Replace all keys for an action (remap). */
    setKeys(action, keys) {
        this.map.set(action, new Set(keys));
    }
    /** Unbind a specific key from an action. */
    removeKey(action, key) {
        const s = this.map.get(action);
        if (s)
            s.delete(key);
    }
    /** Serialize to a plain object for persistence. */
    toJSON() {
        const out = {};
        for (const [action, keys] of this.map)
            out[action] = [...keys];
        return out;
    }
    /** Load bindings from a plain object (e.g. from a save file); replaces the table. */
    static fromJSON(obj) {
        return new KeyBindings(obj);
    }
    /** Reset to the default table. */
    reset() { this.map = new Map(); for (const [a, ks] of Object.entries(DEFAULT_BINDINGS))
        this.map.set(a, new Set(ks)); }
}
//# sourceMappingURL=bindings.js.map