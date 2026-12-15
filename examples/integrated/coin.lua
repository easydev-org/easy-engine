-- coin.lua — a collectible. When the player touches it: +1 score, play a sound, despawn.
function update(e, dt)
  if touching(e, "player") then
    state_add("score", 1)
    play_sound("coin")
    despawn(e)
  end
end
