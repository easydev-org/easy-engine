-- card.lua — when the player clicks this card (pointer_hit == me), mark it "picked".
function update(e, dt)
  if pointer_down() and pointer_hit() == e then
    state_add("clicks", 1)
  end
end
