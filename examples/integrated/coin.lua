-- coin.lua — behaviour for coin entities (referenced from the scene as Script { source = "coin" }).
-- Collected when the player touches it: hide (scale to 0).
function update(e, dt)
  if touching(e, "player") then
    set_scale(e, 0)
  end
end
