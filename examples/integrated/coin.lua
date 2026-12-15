-- coin.lua — a collectible. When the player touches it: +1 score, then despawn.
function update(e, dt)
  if touching(e, "player") then
    state_add("score", 1)
    despawn(e)
  end
end
