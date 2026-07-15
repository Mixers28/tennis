// ---------- Canvas setup ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const W = canvas.width;
const H = canvas.height;

// ---------- Court geometry ----------
const COURT = {
  left: 120,
  right: 360,
  top: 50,
  bottom: 710,
};
COURT.netY = (COURT.top + COURT.bottom) / 2;
COURT.width = COURT.right - COURT.left;

const OUT_MARGIN = 46; // how far outside the lines a ball can still be "in play" for reaching, but landing there is a fault

// ---------- Directions ----------
const DIRS = ['south', 'south-east', 'east', 'north-east', 'north', 'north-west', 'west', 'south-west'];
function dirFromVector(dx, dy) {
  if (dx === 0 && dy === 0) return null;
  const angle = Math.atan2(dy, dx); // screen coords: down is +y
  const deg = (angle * 180 / Math.PI + 360) % 360;
  // 0deg = east, 90deg = south, 180 = west, 270 = north
  const idx = Math.round(deg / 45) % 8;
  const order = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
  return order[idx];
}

// ---------- Sprite loading ----------
// Each character sprite set: { south: Image, north: Image, ... }
// Falls back to a drawn placeholder silhouette until real PixelLab art is loaded.
function makeSpriteSet(color) {
  const set = { loaded: false, color, images: {} };
  return set;
}

const playerSprites = makeSpriteSet('#4d7fff');
const opponentSprites = makeSpriteSet('#ff5a5a');
let ballImage = null;

// Procedural pixel-art hard-court texture (tileable, no external asset needed)
function buildCourtPattern() {
  const size = 8;
  const off = document.createElement('canvas');
  off.width = size; off.height = size;
  const octx = off.getContext('2d');
  octx.fillStyle = '#2f6fae';
  octx.fillRect(0, 0, size, size);
  const shades = ['#2a63a0', '#3579bd', '#2f6fae', '#2f6fae'];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.random() < 0.35) {
        octx.fillStyle = shades[Math.floor(Math.random() * shades.length)];
        octx.fillRect(x, y, 1, 1);
      }
    }
  }
  return ctx.createPattern(off, 'repeat');
}
const courtPattern = buildCourtPattern();

function loadDirectionalSprite(spriteSet, manifest) {
  // manifest: { south: 'assets/player_south.png', ... }
  let remaining = Object.keys(manifest).length;
  Object.entries(manifest).forEach(([dir, src]) => {
    const img = new Image();
    img.onload = () => {
      spriteSet.images[dir] = img;
      remaining--;
      if (remaining === 0) spriteSet.loaded = true;
    };
    img.onerror = () => {
      remaining--;
      if (remaining === 0) spriteSet.loaded = Object.keys(spriteSet.images).length > 0;
    };
    img.src = src;
  });
}

function loadSingleImage(setter, src) {
  const img = new Image();
  img.onload = () => setter(img);
  img.src = src;
}

// Try to load real assets if present; harmless 404s fall back to placeholders.
loadDirectionalSprite(playerSprites, Object.fromEntries(DIRS.map(d => [d, `assets/player_${d}.png`])));
loadDirectionalSprite(opponentSprites, Object.fromEntries(DIRS.map(d => [d, `assets/opponent_${d}.png`])));
loadSingleImage(img => ballImage = img, 'assets/ball.png');

// ---------- Entities ----------
const CHAR_SIZE = 48;
const player = {
  x: (COURT.left + COURT.right) / 2,
  y: COURT.bottom - 60,
  speed: 220,
  facing: 'north',
  moving: false,
};
const opponent = {
  x: (COURT.left + COURT.right) / 2,
  y: COURT.top + 60,
  speed: 150,
  facing: 'south',
  moving: false,
};

const PLAYER_BOUNDS = {
  minX: COURT.left - OUT_MARGIN,
  maxX: COURT.right + OUT_MARGIN,
  minY: COURT.netY + 30,
  maxY: COURT.bottom + 50,
};
const OPPONENT_BOUNDS = {
  minX: COURT.left - OUT_MARGIN,
  maxX: COURT.right + OUT_MARGIN,
  minY: COURT.top - 50,
  maxY: COURT.netY - 30,
};

// ---------- Ball / rally state ----------
const ball = {
  x: player.x, y: player.y - 20, z: 0,
  start: { x: player.x, y: player.y - 20 },
  end: { x: player.x, y: player.y - 20 },
  t: 0, duration: 1, arcHeight: 60,
  hitRadius: 46,
  flying: false,
};

let rally = 0;
let best = Number(localStorage.getItem('tennisBestRally') || 0);
let state = 'serving'; // serving | rally | point-over
let messageTimer = 0;
let serveTimer = 0;

const rallyEl = document.getElementById('rally');
const bestEl = document.getElementById('best');
const messageEl = document.getElementById('message');
bestEl.textContent = best;

function setMessage(text, duration) {
  messageEl.textContent = text;
  messageTimer = duration;
}

// ---------- Input ----------
const keys = {};
window.addEventListener('keydown', e => { keys[e.key.toLowerCase()] = true; });
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });

function readMove() {
  let dx = 0, dy = 0;
  if (keys['w'] || keys['arrowup']) dy -= 1;
  if (keys['s'] || keys['arrowdown']) dy += 1;
  if (keys['a'] || keys['arrowleft']) dx -= 1;
  if (keys['d'] || keys['arrowright']) dx += 1;
  if (dx !== 0 && dy !== 0) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
  return { dx, dy };
}

// ---------- Rally logic ----------
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function startServe() {
  state = 'serving';
  serveTimer = 0.8;
  player.x = (COURT.left + COURT.right) / 2;
  player.y = COURT.bottom - 60;
  opponent.x = (COURT.left + COURT.right) / 2;
  opponent.y = COURT.top + 60;
  ball.x = player.x;
  ball.y = player.y - 20;
  ball.z = 0;
  ball.flying = false;
}

function launchBall(fromX, fromY, toX, toY, speedFactor) {
  ball.start.x = fromX; ball.start.y = fromY;
  ball.end.x = toX; ball.end.y = toY;
  ball.x = fromX; ball.y = fromY;
  ball.t = 0;
  const dist = Math.hypot(toX - fromX, toY - fromY);
  ball.duration = clamp(dist / (520 * speedFactor), 0.45, 1.6);
  ball.arcHeight = clamp(dist * 0.22, 40, 130);
  ball.flying = true;
}

function serveNow() {
  const targetX = clamp(opponent.x + (Math.random() * 120 - 60), COURT.left + 20, COURT.right - 20);
  const targetY = COURT.top + 90 + Math.random() * 60;
  launchBall(player.x, player.y - 20, targetX, targetY, 1);
  state = 'rally';
}

function endPoint(missedBy) {
  state = 'point-over';
  ball.flying = false;
  if (rally > best) {
    best = rally;
    localStorage.setItem('tennisBestRally', String(best));
    bestEl.textContent = best;
  }
  setMessage(`${missedBy} missed! Rally: ${rally}`, 1.4);
  rally = 0;
  rallyEl.textContent = rally;
  setTimeout(startServe, 1400);
}

function speedFactorForRally() {
  return clamp(1 + rally * 0.045, 1, 2.1);
}

function updateRally(dt) {
  ball.t += dt / ball.duration;
  const t = clamp(ball.t, 0, 1);
  ball.x = lerp(ball.start.x, ball.end.x, t);
  ball.y = lerp(ball.start.y, ball.end.y, t);
  ball.z = Math.sin(Math.PI * t) * ball.arcHeight;

  const towardOpponent = ball.end.y < COURT.netY;
  const receiver = towardOpponent ? opponent : player;

  if (t > 0.55 && t < 1) {
    const dist = Math.hypot(ball.x - receiver.x, ball.y - receiver.y);
    if (dist < ball.hitRadius) {
      rally++;
      rallyEl.textContent = rally;
      const isPlayerHit = receiver === player;
      const hitter = receiver;
      const other = isPlayerHit ? opponent : player;
      const offset = clamp((hitter.x - (isPlayerHit ? player.x : opponent.x)), -60, 60);
      let targetX, targetY;
      if (isPlayerHit) {
        targetX = clamp(opponent.x + (Math.random() * 160 - 80) + offset * 0.3, COURT.left + 15, COURT.right - 15);
        targetY = COURT.top + 70 + Math.random() * 90;
      } else {
        targetX = clamp(player.x + (Math.random() * 160 - 80), COURT.left + 15, COURT.right - 15);
        targetY = COURT.bottom - 70 - Math.random() * 90;
      }
      launchBall(hitter.x, hitter.y - 20, targetX, targetY, speedFactorForRally());
      return;
    }
  }

  if (t >= 1) {
    endPoint(towardOpponent ? 'Opponent' : 'You');
  }
}

// ---------- AI ----------
function updateOpponentAI(dt) {
  let targetX = (COURT.left + COURT.right) / 2;
  let targetY = COURT.top + 130;
  if (ball.flying && ball.end.y < COURT.netY) {
    targetX = ball.end.x;
    targetY = clamp(ball.end.y, OPPONENT_BOUNDS.minY, OPPONENT_BOUNDS.maxY);
  }
  const dx = targetX - opponent.x;
  const dy = targetY - opponent.y;
  const dist = Math.hypot(dx, dy);
  opponent.moving = dist > 4;
  if (dist > 4) {
    const step = Math.min(dist, opponent.speed * dt);
    opponent.x += (dx / dist) * step;
    opponent.y += (dy / dist) * step;
    opponent.facing = dirFromVector(dx, dy);
  }
  opponent.x = clamp(opponent.x, OPPONENT_BOUNDS.minX, OPPONENT_BOUNDS.maxX);
  opponent.y = clamp(opponent.y, OPPONENT_BOUNDS.minY, OPPONENT_BOUNDS.maxY);
}

function updatePlayer(dt) {
  const { dx, dy } = readMove();
  player.moving = dx !== 0 || dy !== 0;
  if (player.moving) {
    player.x += dx * player.speed * dt;
    player.y += dy * player.speed * dt;
    player.facing = dirFromVector(dx, dy);
  }
  player.x = clamp(player.x, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
  player.y = clamp(player.y, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
}

// ---------- Drawing ----------
function drawCourt() {
  ctx.fillStyle = '#2f6b3c';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = courtPattern;
  ctx.fillRect(COURT.left, COURT.top, COURT.width, COURT.bottom - COURT.top);

  ctx.strokeStyle = '#f4f4f4';
  ctx.lineWidth = 3;
  ctx.strokeRect(COURT.left, COURT.top, COURT.width, COURT.bottom - COURT.top);

  // service lines
  const serviceTop = COURT.netY - (COURT.netY - COURT.top) * 0.55;
  const serviceBottom = COURT.netY + (COURT.bottom - COURT.netY) * 0.55;
  ctx.beginPath();
  ctx.moveTo(COURT.left, serviceTop); ctx.lineTo(COURT.right, serviceTop);
  ctx.moveTo(COURT.left, serviceBottom); ctx.lineTo(COURT.right, serviceBottom);
  ctx.moveTo((COURT.left + COURT.right) / 2, serviceTop);
  ctx.lineTo((COURT.left + COURT.right) / 2, serviceBottom);
  ctx.stroke();

  // net
  ctx.strokeStyle = '#e8e8e8';
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(COURT.left - 12, COURT.netY);
  ctx.lineTo(COURT.right + 12, COURT.netY);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCharacter(entity, sprites, fallbackColor) {
  const img = sprites.loaded ? sprites.images[entity.facing] : null;
  if (img) {
    ctx.drawImage(img, entity.x - img.width / 2, entity.y - img.height * 0.75);
    return;
  }
  // placeholder silhouette: body + racket + facing indicator
  ctx.save();
  ctx.translate(entity.x, entity.y);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(0, 4, 16, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = fallbackColor;
  ctx.beginPath();
  ctx.arc(0, -18, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2d2a9';
  ctx.beginPath();
  ctx.arc(0, -34, 9, 0, Math.PI * 2);
  ctx.fill();
  const dirVec = {
    north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
    'north-east': [0.7, -0.7], 'north-west': [-0.7, -0.7],
    'south-east': [0.7, 0.7], 'south-west': [-0.7, 0.7],
  }[entity.facing] || [0, 1];
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(dirVec[0] * 14, -18 + dirVec[1] * 14);
  ctx.lineTo(dirVec[0] * 30, -18 + dirVec[1] * 30);
  ctx.stroke();
  ctx.restore();
}

function drawBall() {
  const shadowScale = 1 - clamp(ball.z / 160, 0, 0.7);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.ellipse(ball.x, ball.y, 8 * shadowScale, 4 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  const drawY = ball.y - ball.z;
  if (ballImage) {
    ctx.drawImage(ballImage, ball.x - ballImage.width / 2, drawY - ballImage.height / 2);
  } else {
    ctx.fillStyle = '#d9ff4a';
    ctx.beginPath();
    ctx.arc(ball.x, drawY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#7a9a1a';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

// ---------- Main loop ----------
let lastTime = performance.now();
function frame(now) {
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  updatePlayer(dt);
  updateOpponentAI(dt);

  if (state === 'serving') {
    serveTimer -= dt;
    ball.x = player.x;
    ball.y = player.y - 20;
    if (serveTimer <= 0) serveNow();
  } else if (state === 'rally') {
    updateRally(dt);
  }

  if (messageTimer > 0) {
    messageTimer -= dt;
    if (messageTimer <= 0) messageEl.textContent = '';
  }

  ctx.clearRect(0, 0, W, H);
  drawCourt();

  drawCharacter(opponent, opponentSprites, '#ff5a5a');
  drawCharacter(player, playerSprites, '#4d7fff');
  drawBall();

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
