-- cards_engine.lua — the card battle's STATE and LAYOUT live here and are ticked by the wasm engine.
-- The JS renderer (player.mjs) only reads entity data (body_x/body_tex/text_of/body_tint) and draws
-- it with PixiJS. A single "director" entity runs update(e,dt) every tick; it owns the model
-- (hand/board/hp/mana/turn) and materialises it into engine entities each frame:
--   * one Sprite (+ Text) per card / minion / hero, reused from a pool and repositioned each tick
--   * click routing via entity_at / pointer_down (pointer edges are consumed by the engine per tick)

local W, H = 640, 480
local HERO_R = 34

local LIB = {
  wolf   = { name='Wolf',   cost=1, kind='minion', atk=2, hp=2, color=0x8fbf6f },
  guard  = { name='Guard',  cost=2, kind='minion', atk=2, hp=5, color=0xbfa06f },
  golem  = { name='Golem',  cost=4, kind='minion', atk=5, hp=6, color=0x6f8fbf },
  dragon = { name='Dragon', cost=7, kind='minion', atk=8, hp=8, color=0xbf6f6f },
  bolt   = { name='Bolt',   cost=1, kind='spell',  dmg=2,   color=0xbfa06f },
  fire   = { name='Fireball',cost=4, kind='spell', dmg=6,   color=0xbf6f4f },
  heal   = { name='Heal',   cost=2, kind='spell',  heal=4,  color=0x6fbf8f },
}
local DECK = {'wolf','wolf','guard','guard','golem','golem','dragon','bolt','bolt','fire','heal','heal'}

local uid = 1
local function mkdeck()
  local d = {}
  for _,k in ipairs(DECK) do
    local c = LIB[k]
    d[#d+1] = { uid=uid, key=k, name=c.name, cost=c.cost, kind=c.kind,
                atk=c.atk, hp=c.hp, dmg=c.dmg, heal=c.heal, color=c.color }
    uid = uid + 1
  end
  return d
end
local function shuffle(a) for i=#a,2,-1 do local j=math.random(i); a[i],a[j]=a[j],a[i] end return a end
local function draw_from(side,n) for _=1,n do if #side.deck>0 and #side.hand<7 then side.hand[#side.hand+1]=table.remove(side.deck) end end end

local G
local function newgame()
  local p = { hp=30, mana=1, maxmana=1, deck=shuffle(mkdeck()), hand={}, board={} }
  local en= { hp=30, mana=0, maxmana=0, deck=shuffle(mkdeck()), hand={}, board={} }
  draw_from(p,4); draw_from(en,4)
  G = { player=p, enemy=en, turn='player', over=nil, sel=nil }
end

-- ---- visual slot pool (entities reused across frames) ----
local slots = {}
local cursor = 1
local function slot()
  local s = slots[cursor]
  if not s then s = { e = spawn() }; slots[cursor] = s end
  cursor = cursor + 1
  return s.e
end
local function begin_frame() cursor = 1 end
local function end_frame()
  for i=cursor,#slots do ent_hide(slots[i].e) end
end

-- card plate: a tinted sprite box
local function plate(x,y,w,h,tint,z)
  local e = slot(); set_pos(e,x,y); set_sprite(e,'crate',w,h); set_tint(e,tint); set_z(e,z); return e
end
-- text label (own slot so we can have many)
local function label(x,y,str,size,color,z)
  local e = slot(); set_pos(e,x,y); set_sprite(e,'',1,1); set_z(e,z)
  text_show(e,str,size,color,z,0.5,0.5)
  return e
end
-- a sprite-backed card that ALSO needs text: we give it one label entity beside it (see callers)

local function enemy_hero_pos() return W/2, 46 end
local function player_hero_pos() return 62, H-84 end
local HAND_W, HAND_H = 76, 104
local function hand_pos(i,n)
  local gap=6; local total=n*HAND_W+(n-1)*gap
  local sx=W/2-total/2+HAND_W/2
  return sx+(i-1)*(HAND_W+gap), H-84
end
local function board_pos(i,n,side)
  local sp=84; local total=(n-1)*sp; local sx=W/2-total/2
  local y = (side=='player') and (H-160) or 158
  return sx+(i-1)*sp, y
end
local function enemy_target_at(x,y)
  local hx,hy=enemy_hero_pos()
  if (x-hx)^2+(y-hy)^2 <= (HERO_R+14)^2 then return 'hero' end
  local n=#G.enemy.board
  for i=1,n do local cx,cy=board_pos(i,n,'enemy')
    if math.abs(x-cx)<=36 and math.abs(y-cy)<=48 then return 'minion',i end end
  return nil
end

local function remove_hand(card)
  for i,c in ipairs(G.player.hand) do if c.uid==card.uid then table.remove(G.player.hand,i); return end end
end
local function play_minion(card)
  remove_hand(card); G.player.mana=G.player.mana-card.cost
  G.player.board[#G.player.board+1]={uid=card.uid,name=card.name,atk=card.atk,hp=card.hp,color=card.color,exhausted=true}
end
local function endturn()
  if G.turn~='player' then return end
  G.sel=nil; G.turn='enemy'
  for _,m in ipairs(G.player.board) do m.exhausted=false end
  G.enemy.maxmana=math.min(10,G.enemy.maxmana+1); G.enemy.mana=G.enemy.maxmana
  draw_from(G.enemy,1)
  local played=false
  for i,c in ipairs(G.enemy.hand) do
    if c.kind=='minion' and c.cost<=G.enemy.mana and #G.enemy.board<7 then
      G.enemy.mana=G.enemy.mana-c.cost
      G.enemy.board[#G.enemy.board+1]={uid=c.uid,name=c.name,atk=c.atk,hp=c.hp,color=c.color,exhausted=true}
      table.remove(G.enemy.hand,i); played=true; break
    end
  end
  for i=#G.enemy.board,1,-1 do
    local m=G.enemy.board[i]
    if m and not m.exhausted then
      m.exhausted=true
      if #G.player.board>0 then
        local t=G.player.board[1]; t.hp=t.hp-m.atk; m.hp=m.hp-(t.atk or 0)
        if t.hp<=0 then table.remove(G.player.board,1) end
        if m.hp<=0 then table.remove(G.enemy.board,i) end
      else G.player.hp=G.player.hp-m.atk end
    end
  end
  G.player.maxmana=math.min(10,G.player.maxmana+1); G.player.mana=G.player.maxmana
  draw_from(G.player,1)
  G.turn='player'
end

local function on_click(x,y)
  if G.over then newgame(); return end
  if x>=W-190 and x<=W-20 and y>=H-70 and y<=H-20 then endturn(); return end
  for i,c in ipairs(G.player.hand) do
    local cx,cy=hand_pos(i,#G.player.hand)
    if math.abs(x-cx)<=48 and math.abs(y-cy)<=64 then
      if c.cost>G.player.mana then return end
      if c.kind=='spell' then
        if c.heal then remove_hand(c); G.player.mana=G.player.mana-c.cost; G.player.hp=math.min(30,G.player.hp+c.heal)
        else G.sel={kind='spell',card=c} end
      else if #G.player.board<7 then play_minion(c) end end
      return
    end
  end
  if G.sel and G.sel.kind=='spell' then
    local t,idx=enemy_target_at(x,y)
    if t=='hero' then remove_hand(G.sel.card); G.player.mana=G.player.mana-G.sel.card.cost; G.enemy.hp=G.enemy.hp-(G.sel.card.dmg or 0); G.sel=nil
    elseif t=='minion' then
      remove_hand(G.sel.card); G.player.mana=G.player.mana-G.sel.card.cost
      local m=G.enemy.board[idx]; if m then m.hp=m.hp-(G.sel.card.dmg or 0); if m.hp<=0 then table.remove(G.enemy.board,idx) end end
      G.sel=nil
    end
  end
end

function update(e, dt)
  if not G then newgame() end
  if pointer_down() then on_click(pointer_x(), pointer_y()) end
  if not G.over then
    if G.enemy.hp<=0 then G.over='win' elseif G.player.hp<=0 then G.over='lose' end
  end

  begin_frame()
  -- heroes
  local hx,hy=enemy_hero_pos()
  plate(hx,hy,HERO_R*2,HERO_R*2,0x5a2222,60)
  label(hx,hy,tostring(G.enemy.hp),28,0xffffff,70)
  label(hx,hy+HERO_R+12,'Enemy Hero',13,0xffb0b0,70)
  label(hx+HERO_R+14,hy,'Mana '..G.enemy.mana..'/'..G.enemy.maxmana,18,0x8ab4ff,70)

  local px,py=player_hero_pos()
  plate(px,py,HERO_R*2,HERO_R*2,0x1d4a2a,60)
  label(px,py,tostring(G.player.hp),28,0xffffff,70)
  label(px,py+HERO_R+12,'You',13,0xa8ffbf,70)
  label(px+HERO_R+14,py,'Mana '..G.player.mana..'/'..G.player.maxmana,18,0x8ab4ff,70)

  -- enemy minions
  local n=#G.enemy.board
  for i,m in ipairs(G.enemy.board) do
    local x,y=board_pos(i,n,'enemy')
    plate(x,y,62,80,m.color,20)
    label(x,y-26,m.name,10,0xffffff,30)
    label(x-19,y+26,tostring(m.atk),14,0xffe08a,30)
    label(x+19,y+26,tostring(m.hp),14,0xff9a9a,30)
  end
  -- player minions
  n=#G.player.board
  for i,m in ipairs(G.player.board) do
    local x,y=board_pos(i,n,'player')
    plate(x,y,62,80,m.color,20)
    label(x,y-26,m.name,10,0xffffff,30)
    label(x-19,y+26,tostring(m.atk),14,0xffe08a,30)
    label(x+19,y+26,tostring(m.hp),14,0xff9a9a,30)
  end
  -- hand
  n=#G.player.hand
  for i,c in ipairs(G.player.hand) do
    local x,y=hand_pos(i,n)
    plate(x,y,HAND_W,HAND_H,c.color,10)
    label(x,y-34,c.name,12,0xffffff,15)
    if c.kind=='spell' then
      label(x,y+28,c.dmg and ('DMG '..c.dmg) or ('HEAL '..(c.heal or 0)),14,c.dmg and 0xffd27a or 0x9affc0,15)
    else
      label(x-22,y+32,tostring(c.atk),16,0xffe08a,15)
      label(x+22,y+32,tostring(c.hp),16,0xff9a9a,15)
    end
    label(x-26,y-40,tostring(c.cost),13,0xffffff,16)
  end
  -- end turn label
  label(W-64,H-28,(G.turn=='player' and 'End Turn' or 'Enemy...'),14,0xffffff,70)
  if G.over then
    label(W/2,H/2-24,(G.over=='win' and 'YOU WIN' or 'YOU LOSE'),44,(G.over=='win' and 0x7ee787 or 0xff7b72),200)
    label(W/2,H/2+22,'(click to restart)',14,0xcccccc,200)
  end
  end_frame()
end
