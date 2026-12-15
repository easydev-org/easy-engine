-- example gameplay script: compute a score, print it, return it
local score = 0
for i = 1, 5 do score = score + i * 10 end
print("score=" .. score)
return score
