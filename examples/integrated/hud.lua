-- hud.lua — show the click count on the HUD label.
function update(e, dt)
  set_text(e, "clicks: " .. state_get("clicks"))
end
