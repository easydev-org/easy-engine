-- cards_engine.lua — card battle state, layout, animation AND drag interaction, ticked by the wasm
-- engine. player.mjs only reads entity data (body_x/body_y/body_w/body_h/body_tint/body_radius/
-- body_alpha/body_rot/text_*) and draws with PixiJS. One "director" entity runs update(e,dt) per tick.
--
-- Interaction is Hearthstone-style drag:
--   * press a hand card -> drag it; a dashed arrow follows the pointer; release to play.
--       minion  : drop on the table (above your hand)
--       spell w/ damage : drop on an enemy minion or the enemy hero to cast
--       spell heal      : release anywhere to heal yourself
--   * press one of your ready minions -> drag; release on an enemy minion / hero to attack.
-- A quick tap (no drag) also works as a click fallback for accessibility.

local W, H = 640, 480
local HERO_R = 34
local T = 0

local LIB = {
  wolf   = { name='Wolf',   cost=1, kind='minion', atk=2, hp=2, color=0x6f9f5f },
  guard  = { name='Guard',  cost=2, kind='minion', atk=2, hp=5, color=0x9f8a5f },
  golem  = { name='Golem',  cost=4, kind='minion', atk=5, hp=6, color=0x5f7f9f },
  dragon = { name='Dragon', cost=7, kind='minion', atk=8, hp=8, color=0x9f5f5f },
  bolt   = { name='Bolt',   cost=1, kind='spell', dmg=2,  color=0x9f8a5f },
  fire   = { name='Fireball',cost=4,kind='spell', dmg=6,  color=0x9f6f4f },
  heal   = { name='Heal',   cost=2, kind='spell', heal=4, color=0x5f9f7f },
}
local DECK = {'wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'}

local uid = 1
local function mkdeck()
  local d = {}
  for _,k in ipairs(DECK) do
    local c=LIB[k]
    d[#d+1]={uid=uid,key=k,name=c.name,cost=c.cost,kind=c.kind,atk=c.atk,hp=c.hp,dmg=c.dmg,heal=c.heal,color=c.color}
    uid=uid+1
  end
  return d
end
local function shuffle(a) for i=#a,2,-1 do local j=math.random(i); a[i],a[j]=a[j],a[i] end return a end
local function draw_from(side,n) for _=1,n do if #side.deck>0 and #side.hand<7 then side.hand[#side.hand+1]=table.remove(side.deck) end end end

local G
local function newgame()
  local p={hp=30,mana=1,maxmana=1,deck=shuffle(mkdeck()),hand={},board={}}
  local en={hp=30,mana=0,maxmana=0,deck=shuffle(mkdeck()),hand={},board={}}
  draw_from(p,4); draw_from(en,4)
  G={player=p,enemy=en,turn='player',over=nil,sel=nil,tween={}}
end

-- ---------- visual slot pool ----------
local slots={}; local cursor=1
local function slot()
  local s=slots[cursor]
  if not s then s={e=spawn()}; slots[cursor]=s end
  cursor=cursor+1
  return s.e
end
local function begin_frame() cursor=1 end
local function end_frame() for i=cursor,#slots do ent_hide(slots[i].e) end end

local function plate(x,y,w,h,tint,z,radius,alpha)
  local e=slot(); set_pos(e,x,y); set_sprite(e,'__plate__',w,h); set_tint(e,tint); set_z(e,z)
  set_radius(e,radius or 10); set_alpha(e,alpha or 1); set_rot(e,0)
  return e
end
local function label(x,y,str,size,color,z,alpha)
  local e=slot(); set_pos(e,x,y); set_sprite(e,'',0,0); set_z(e,z)
  text_show(e,str,size,color,z,0.5,0.5); set_text_alpha(e,alpha or 1)
  return e
end
-- a rotated thin rectangle from (x0,y0)->(x1,y1): a dash / arrow segment
local function seg(x0,y0,x1,y1,color,z,thick,alpha)
  local dx,dy=x1-x0,y1-y0; local len=math.sqrt(dx*dx+dy*dy)
  if len<0.01 then return end
  local e=plate((x0+x1)/2,(y0+y1)/2, len, thick or 5, color, z or 240, 2, alpha or 0.95)
  set_rot(e, math.atan(dy,dx))
  return e
end
-- dashed curved-ish arrow from origin to pointer, with a winged arrowhead
local function draw_arrow(x0,y0,x1,y1,color)
  local dx,dy=x1-x0,y1-y0; local dist=math.sqrt(dx*dx+dy*dy)
  if dist<6 then return end
  local ux,uy=dx/dist,dy/dist
  local d=0
  while d < dist-22 do
    seg(x0+ux*d, y0+uy*d, x0+ux*(d+11), y0+uy*(d+11), color, 240, 5, 0.95)
    d=d+20
  end
  local ang=math.atan(dy,dx)
  local hx,hy=x1-ux*2, y1-uy*2
  seg(hx,hy, hx-18*math.cos(ang-0.45), hy-18*math.sin(ang-0.45), color, 241, 6, 1)
  seg(hx,hy, hx-18*math.cos(ang+0.45), hy-18*math.sin(ang+0.45), color, 241, 6, 1)
end

-- ---------- layout ----------
local HAND_W,HAND_H=76,104
local HAND_L=118
local HAND_R=W-140
local function enemy_hero_pos() return W/2, 44 end
local function player_hero_pos() return 58, H-70 end
local function hand_layout(n)
  local gap=6; local avail=HAND_R-HAND_L; local cw=HAND_W
  if n*cw+(n-1)*gap>avail then cw=math.max(40,(avail-(n-1)*gap)/n) end
  local total=n*cw+(n-1)*gap
  local sx=HAND_L+(avail-total)/2+cw/2
  return cw,sx,gap
end
local function hand_pos(i,n)
  local cw,sx,gap=hand_layout(n)
  return sx+(i-1)*(cw+gap), H-72, cw
end
local function board_pos(i,n,side)
  local sp=80; local total=(n-1)*sp; local sx=W/2-total/2
  local y=(side=='player') and (H-155) or 150
  return sx+(i-1)*sp, y
end
-- what is under (x,y) on the enemy side?
local function enemy_target_at(x,y)
  local hx,hy=enemy_hero_pos()
  if (x-hx)^2+(y-hy)^2 <= (HERO_R+18)^2 then return {type='hero'} end
  local n=#G.enemy.board
  for i=1,n do local cx,cy=board_pos(i,n,'enemy')
    if math.abs(x-cx)<=34 and math.abs(y-cy)<=46 then return {type='minion', idx=i, minion=G.enemy.board[i]} end
  end
  return nil
end
-- what hand card / own minion is at (x,y)?
local function hand_card_at(x,y)
  for i,c in ipairs(G.player.hand) do
    local cx,cy,cw=hand_pos(i,#G.player.hand)
    if math.abs(x-cx)<=cw/2 and math.abs(y-cy)<=HAND_H/2 then return c end
  end
  return nil
end
local function own_minion_at(x,y)
  local n=#G.player.board
  for i,m in ipairs(G.player.board) do
    local cx,cy=board_pos(i,n,'player')
    if math.abs(x-cx)<=34 and math.abs(y-cy)<=46 then return m,i end
  end
  return nil
end

-- ---------- model ops ----------
local function remove_hand(card)
  for i,c in ipairs(G.player.hand) do if c.uid==card.uid then table.remove(G.player.hand,i); return end end
end
local function pop(tag,x,y,color) G.tween[#G.tween+1]={x=x,y=y,age=0,str=tag,color=color} end

local function play_minion(card)
  if #G.player.board>=7 then return end
  remove_hand(card); G.player.mana=G.player.mana-card.cost
  G.player.board[#G.player.board+1]={uid=card.uid,name=card.name,atk=card.atk,hp=card.hp,color=card.color,exhausted=true,born=T}
end
local function cast_damage(card, tx,ty, target)
  remove_hand(card); G.player.mana=G.player.mana-card.cost
  local d=card.dmg or 0
  if target.type=='hero' then
    G.enemy.hp=G.enemy.hp-d; local hx,hy=enemy_hero_pos(); pop('-'..d,hx,hy,0xffd27a)
  else
    local m=target.minion; m.hp=m.hp-d
    pop('-'..d,tx,ty,0xffd27a)
    if m.hp<=0 then
      for i,mm in ipairs(G.enemy.board) do if mm==m then table.remove(G.enemy.board,i); break end end
    end
  end
end
local function cast_heal(card)
  remove_hand(card); G.player.mana=G.player.mana-card.cost
  G.player.hp=math.min(30,G.player.hp+(card.heal or 0))
  local px,py=player_hero_pos(); pop('+'..(card.heal or 0),px,py,0x7ee787)
end
local function player_attack(m, target)
  if m.exhausted then return end
  m.exhausted=true
  if target.type=='hero' then
    G.enemy.hp=G.enemy.hp-m.atk; local hx,hy=enemy_hero_pos(); pop('-'..m.atk,hx,hy,0xff6b6b)
  else
    local e=target.minion; e.hp=e.hp-m.atk; m.hp=m.hp-(e.atk or 0)
    local ex,ey=board_pos(target.idx,#G.enemy.board,'enemy'); pop('-'..m.atk,ex,ey,0xff6b6b)
    if e.hp<=0 then for i,mm in ipairs(G.enemy.board) do if mm==e then table.remove(G.enemy.board,i); break end end end
    if m.hp<=0 then for i,mm in ipairs(G.player.board) do if mm==m then table.remove(G.player.board,i); break end end end
  end
end

local function endturn()
  if G.turn~='player' then return end
  G.sel=nil; G.turn='enemy'
  for _,m in ipairs(G.player.board) do m.exhausted=false end
  G.enemy.maxmana=math.min(10,G.enemy.maxmana+1); G.enemy.mana=G.enemy.maxmana
  draw_from(G.enemy,1)
  for i,c in ipairs(G.enemy.hand) do
    if c.kind=='minion' and c.cost<=G.enemy.mana and #G.enemy.board<7 then
      G.enemy.mana=G.enemy.mana-c.cost
      G.enemy.board[#G.enemy.board+1]={uid=c.uid,name=c.name,atk=c.atk,hp=c.hp,color=c.color,exhausted=true,born=T}
      table.remove(G.enemy.hand,i); break
    end
  end
  for i=#G.enemy.board,1,-1 do
    local m=G.enemy.board[i]
    if m and not m.exhausted then
      m.exhausted=true
      if #G.player.board>0 then
        local t=G.player.board[1]; t.hp=t.hp-m.atk; m.hp=m.hp-(t.atk or 0)
        local bx,by=board_pos(1,#G.player.board,'player'); pop('-'..m.atk,bx,by,0xff6b6b)
        if t.hp<=0 then table.remove(G.player.board,1) end
        if m.hp<=0 then table.remove(G.enemy.board,i) end
      else
        G.player.hp=G.player.hp-m.atk; local px,py=player_hero_pos(); pop('-'..m.atk,px,py,0xff6b6b)
      end
    end
  end
  G.player.maxmana=math.min(10,G.player.maxmana+1); G.player.mana=G.player.maxmana
  draw_from(G.player,1); G.turn='player'
end

-- ---------- drag state ----------
local D=nil   -- {kind='play'|'attack', card|minion, ox,oy}
local function press(x,y)
  if G.over then newgame(); return end
  -- end turn button
  if x>=W-64-58 and x<=W-64+58 and y>=H-26-18 and y<=H-26+18 then endturn(); return end
  if G.turn~='player' then return end

  -- tap fallback: if something is selected, a tap on an enemy resolves it
  if G.sel then
    local t=enemy_target_at(x,y)
    if t then
      if G.sel.kind=='attacker' then player_attack(G.sel.minion,t)
      elseif G.sel.kind=='spell' then cast_damage(G.sel.card,x,y,t) end
      G.sel=nil; return
    end
  end

  local card=hand_card_at(x,y)
  if card then
    if card.cost>G.player.mana then return end
    D={kind='play',card=card,ox=x,oy=y}; return
  end
  local m=own_minion_at(x,y)
  if m and not m.exhausted then
    D={kind='attack',minion=m,ox=x,oy=y}; return
  end
end

local function release(x,y)
  if not D then return end
  local d=D; D=nil
  local moved=(x-d.ox)^2+(y-d.oy)^2 > 14*14

  if d.kind=='play' then
    local card=d.card
    if card.kind=='spell' then
      if card.heal then cast_heal(card); return end
      local t=enemy_target_at(x,y)
      if t then cast_damage(card,x,y,t)
      elseif not moved then G.sel={kind='spell',card=card}  -- tap: wait for a target
      end
      return
    else
      -- minion: drop on table (or tap anywhere / tapped without drag)
      if not moved or y < H-150 then play_minion(card) end
      return
    end
  end

  if d.kind=='attack' then
    local t=enemy_target_at(x,y)
    if t then player_attack(d.minion,t)
    elseif not moved then G.sel={kind='attacker',minion=d.minion} end
    return
  end
end

-- ease-out
local function ease(t) return 1-(1-t)*(1-t) end

function update(e, dt)
  if not G then newgame() end
  T=T+dt
  if pointer_down() then press(pointer_x(), pointer_y()) end
  if pointer_up() then release(pointer_x(), pointer_y()) end
  -- update an in-progress drag's live pointer
  if D then D.px=pointer_x(); D.py=pointer_y() end
  if not G.over then
    if G.enemy.hp<=0 then G.over='win' elseif G.player.hp<=0 then G.over='lose' end
  end

  begin_frame()
  -- heroes
  local hx,hy=enemy_hero_pos()
  plate(hx,hy,HERO_R*2,HERO_R*2,0x5a2222,60,HERO_R)
  label(hx,hy,tostring(G.enemy.hp),26,0xffffff,70)
  label(hx,hy+HERO_R+14,'Enemy',12,0xffb0b0,70)
  label(hx+HERO_R+12,hy-6,'HP '..G.enemy.hp,13,0xffc0c0,70)
  label(hx+HERO_R+12,hy+10,'Mana '..G.enemy.mana..'/'..G.enemy.maxmana,13,0x8ab4ff,70)

  local px,py=player_hero_pos()
  plate(px,py,HERO_R*2,HERO_R*2,0x1d4a2a,60,HERO_R)
  label(px,py,tostring(G.player.hp),26,0xffffff,70)
  label(px,py+HERO_R+14,'You',12,0xa8ffbf,70)
  label(px+HERO_R+12,py-6,'HP '..G.player.hp,13,0x9affb0,70)
  label(px+HERO_R+12,py+10,'Mana '..G.player.mana..'/'..G.player.maxmana,13,0x8ab4ff,70)

  -- the valid drop target under the pointer while dragging (glow)
  local hover = D and enemy_target_at(pointer_x(), pointer_y()) or nil

  -- enemy minions
  local n=#G.enemy.board
  for i,m in ipairs(G.enemy.board) do
    local x,y=board_pos(i,n,'enemy')
    local a,dy=1,0
    if m.born then local age=T-m.born; if age<0.22 then local k=ease(age/0.22); a=k; dy=(1-k)*-18 if k>=1 then m.born=nil end end end
    plate(x,y,60,80,m.color,20,10,a)
    if hover and hover.type=='minion' and hover.idx==i then
      plate(x,y,66,86,0xff5555,21,12,0.9)
    end
    label(x,y-26+dy,m.name,10,0xffffff,30,a)
    label(x-18,y+24+dy,tostring(m.atk),14,0xffe08a,30,a)
    label(x+18,y+24+dy,tostring(m.hp),14,0xff9a9a,30,a)
  end
  -- player minions (ready ones get a green ring; lift while dragging this one)
  n=#G.player.board
  for i,m in ipairs(G.player.board) do
    local x,y=board_pos(i,n,'player')
    local a,dy=1,0
    if m.born then local age=T-m.born; if age<0.25 then local k=ease(age/0.25); a=k; dy=(1-k)*-26 if k>=1 then m.born=nil end end end
    plate(x,y+dy,60,80,m.color,20,10,a)
    if G.sel and G.sel.kind=="attacker" and G.sel.minion==m then
      plate(x,y+dy,68,88,0x7ee787,21,12,0.9)
    elseif not m.exhausted and G.turn=='player' and not G.over then
      plate(x,y+dy,66,86,0x7ee787,19,12,0.5)
    end
    label(x,y-26+dy,m.name,10,0xffffff,30,a)
    label(x-18,y+24+dy,tostring(m.atk),14,0xffe08a,30,a)
    label(x+18,y+24+dy,tostring(m.hp),14,0xff9a9a,30,a)
  end
  -- enemy hero glow if it is the hover target
  if hover and hover.type=='hero' then
    plate(hx,hy,HERO_R*2+8,HERO_R*2+8,0xff5555,61,HERO_R+4,0.8)
  end

  -- hand
  n=#G.player.hand
  for i,c in ipairs(G.player.hand) do
    local x,y,cw=hand_pos(i,n)
    local dragging_this = D and D.kind=='play' and D.card==c
    local a = (c.cost<=G.player.mana) and 1 or 0.55
    local lift = (G.sel and G.sel.card==c) and 16 or 0
    if dragging_this then
      -- the dragged card is drawn as the ghost at the pointer (below); draw a dimmed slot
      plate(x,y,cw,HAND_H,c.color,10,10,0.25)
    else
      plate(x,y-lift,cw,HAND_H,c.color,10,10,a)
      plate(x-cw/2+6,y-lift-HAND_H/2+6,22,22,0x2f6fd0,16,11,a)
      label(x-cw/2+6,y-lift-HAND_H/2+6,tostring(c.cost),13,0xffffff,17,a)
      label(x,y-lift-34,c.name,12,0xffffff,15,a)
      if c.kind=='spell' then
        label(x,y-lift+30,c.dmg and ('DMG '..c.dmg) or ('HEAL '..(c.heal or 0)),14,c.dmg and 0xffd27a or 0x9affc0,15,a)
      else
        label(x-20,y-lift+34,tostring(c.atk),16,0xffe08a,15,a)
        label(x+20,y-lift+34,tostring(c.hp),16,0xff9a9a,15,a)
      end
    end
  end

  -- end turn button
  local bt=G.turn=='player'
  plate(W-64,H-26,116,36,bt and 0x1f6feb or 0x25303d,70,10,1)
  label(W-64,H-26,bt and 'End Turn' or 'Enemy...',14,0xffffff,71)

  -- active drag: ghost card at pointer + dashed arrow from origin
  if D then
    local gx,gy=pointer_x(),pointer_y()
    if D.kind=='play' then
      local c=D.card
      local targetable = (c.kind=='spell' and c.dmg)
      local col = (targetable and hover) and 0xff4d4d or 0x9ad0ff
      if c.kind=='minion' then col = 0x8effa0 end
      draw_arrow(D.ox,D.oy,gx,gy,col)
      -- ghost
      plate(gx,gy,70,96,c.color,250,10,0.92)
      label(gx,gy-28,c.name,12,0xffffff,251,1)
      if c.kind=='spell' then
        label(gx,gy+28,c.dmg and ('DMG '..c.dmg) or ('HEAL '..(c.heal or 0)),14,c.dmg and 0xffd27a or 0x9affc0,251,1)
      else
        label(gx-20,gy+30,tostring(c.atk),15,0xffe08a,251,1)
        label(gx+20,gy+30,tostring(c.hp),15,0xff9a9a,251,1)
      end
    elseif D.kind=='attack' then
      local col = hover and 0xff4d4d or 0x8effa0
      draw_arrow(D.ox,D.oy,gx,gy,col)
    end
  end

  -- floating damage/heal numbers
  for i=#G.tween,1,-1 do
    local f=G.tween[i]; f.age=f.age+dt; local k=f.age/0.9
    if k>=1 then table.remove(G.tween,i)
    else label(f.x,f.y-30*k,f.str,22,f.color,260,1-k) end
  end

  if G.over then
    plate(W/2,H/2,300,120,0x000000,300,16,0.7)
    label(W/2,H/2-20,(G.over=='win' and 'YOU WIN' or 'YOU LOSE'),44,(G.over=='win' and 0x7ee787 or 0xff7b72),301)
    label(W/2,H/2+24,'(click to restart)',14,0xcccccc,301)
  end
  end_frame()
end
