// Scene player: load a scene JSON (exported by the editor) and run it. Closes the editor->play loop.
// URL: player.html?scene=my-scene.json (defaults to scene.json). Renders sprites/shapes/text, loads
// an atlas if present, and supports basic interaction (drag to move any entity, click to select shows
// its name). This is a minimal *runtime* — games extend it with their own update logic.
import { Game } from './game.js';
import { deserialize } from './scene.js';
const W = 800, H = 600;
async function main() {
    const game = await Game.create({ width: W, height: H, background: '#0f141b' });
    game.mount(document.getElementById('stage'));
    const fit = () => { const k = Math.min(innerWidth / W, innerHeight / H); document.getElementById('stage').style.transform = `scale(${k})`; };
    addEventListener('resize', fit);
    fit();
    // atlas (optional)
    try {
        const atlas = await (await fetch('./atlas.json')).json();
        await game.renderer.loadAtlas('./' + atlas.image, atlas.frames);
    }
    catch { /* no atlas */ }
    // scene from ?scene= or scene.json
    const param = new URLSearchParams(location.search).get('scene') || 'scene.json';
    let scene;
    try {
        scene = await (await fetch(param)).json();
    }
    catch (err) {
        document.getElementById('stage').innerHTML = `<pre style="color:#f66;padding:20px">Failed to load ${param}: ${err}</pre>`;
        return;
    }
    const ents = deserialize(game.world, scene);
    // simple runtime: drag any entity; click selects (title shows name)
    let sel;
    let dragging = false, dx = 0, dy = 0;
    const label = document.getElementById('hint');
    label.textContent = `Loaded ${ents.length} entities from ${param} — drag to move, click to select`;
    game.start({
        hitTest: (x, y) => game.hitTestPoint(x, y),
        update: () => {
            const p = game.input.pointer;
            if (p.down) {
                const hit = game.hitTestPoint(p.x, p.y);
                sel = hit;
                if (sel) {
                    dx = p.x - sel.transform.pos.x;
                    dy = p.y - sel.transform.pos.y;
                    dragging = true;
                }
            }
            if (p.pressed && dragging && sel) {
                sel.transform.pos.x = p.x - dx;
                sel.transform.pos.y = p.y - dy;
            }
            if (p.up)
                dragging = false;
        },
    });
    window.__player = {
        get count() { return game.world.count(); },
        get selected() { return sel?.name; },
        /** current animation frame of the named entity (for tests) */
        frameOf(name) { const e = [...game.world.iterate()].find(x => x.name === name); return e?.sprite?.frame ?? -1; },
        /** replace the running scene with a serialized one (round-trip test / hot-load) */
        loadScene(json) { deserialize(game.world, json); return game.world.count(); },
        game,
    };
}
main().catch(e => { console.error(e); document.body.innerHTML = `<pre style="color:#f66;padding:20px">${e}</pre>`; });
//# sourceMappingURL=player.js.map