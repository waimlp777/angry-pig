(() => {
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');

  // Logical 16:9 landscape resolution
  const W = 960;
  const H = 540;

  // Physics & limits
  const GRAVITY = 420;
  const MAX_PROJECTILES = 300;
  const SPLIT_VISUAL_CAP = 20;

  // DOM elements
  const levelNumEl = document.getElementById('level-num');
  const playerHpFill = document.getElementById('player-hp-fill');
  const enemyHpFill = document.getElementById('enemy-hp-fill');
  const playerHpText = document.getElementById('player-hp-text');
  const enemyHpText = document.getElementById('enemy-hp-text');
  const autofireBtn = document.getElementById('autofire-btn');
  const muteBtn = document.getElementById('mute-btn');
  const restartBtn = document.getElementById('restart-btn');
  const aimHint = document.getElementById('aim-hint');
  const modalOverlay = document.getElementById('modal-overlay');
  const modalIcon = document.getElementById('modal-icon');
  const modalTitle = document.getElementById('modal-title');
  const modalDesc = document.getElementById('modal-desc');
  const modalPrimaryBtn = document.getElementById('modal-primary-btn');
  const modalSecondaryBtn = document.getElementById('modal-secondary-btn');

  // Resize canvas with DPR for crisp rendering
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  // Terrain: tall arched hill in the center of the 16:9 battlefield
  function getTerrainY(x) {
    const base = 472;
    const hillHeight = 175;
    const center = W / 2;
    const sigma = 165;
    const dx = x - center;
    return base - hillHeight * Math.exp(-(dx * dx) / (2 * sigma * sigma));
  }

  function getTerrainSlopeAngle(x) {
    const eps = 2;
    const dy = getTerrainY(x + eps) - getTerrainY(x - eps);
    return Math.atan2(dy, eps * 2);
  }

  // Game state
  let level = 1;
  let gameState = 'playing'; // 'playing' | 'won' | 'lost'
  let autoFire = false;
  let autoFireTimer = 0;
  let playerCooldown = 0;
  let enemyFireTimer = 2.8;
  let shakeTime = 0;
  let shakeIntensity = 0;
  let elapsed = 0;

  let playerCastle = null;
  let enemyCastle = null;
  let gates = [];
  let projectiles = [];
  let particles = [];
  let floatingTexts = [];
  let clouds = [];

  // Input / aiming state
  let isDragging = false;
  let dragStart = { x: 0, y: 0 };
  let dragCurrent = { x: 0, y: 0 };
  let aimAngle = -Math.PI / 3;
  let aimPower = 540;
  let hasFiredOnce = false;

  // Initialize clouds
  for (let i = 0; i < 7; i++) {
    clouds.push({
      x: Math.random() * W,
      y: 60 + Math.random() * 140,
      scale: 0.6 + Math.random() * 0.7,
      speed: 10 + Math.random() * 16
    });
  }

  // Castle builder
  function createCastle(isPlayer, lvl) {
    const centerX = isPlayer ? 128 : W - 138;
    const groundY = getTerrainY(centerX);
    const angle = getTerrainSlopeAngle(centerX) * 0.6;

    const cols = isPlayer ? 4 : Math.min(6, 4 + Math.floor((lvl + 1) / 2));
    const rows = isPlayer ? 4 : Math.min(6, 4 + Math.floor(lvl / 2));
    const bw = 24;
    const bh = 20;
    const bricks = [];

    const totalWidth = cols * bw;
    const startX = -totalWidth / 2;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Leave crenellations on the top row
        if (r === rows - 1 && c % 2 === 1 && cols >= 4) continue;

        const isCore =
          r === 0 &&
          (c === Math.floor(cols / 2) || c === Math.floor((cols - 1) / 2));
        const maxHp = isPlayer
          ? isCore ? 45 : 22
          : isCore ? 40 + lvl * 18 : 16 + lvl * 8;

        bricks.push({
          lx: startX + c * bw + bw / 2,
          ly: -18 - r * bh - bh / 2,
          w: bw - 1.5,
          h: bh - 1.5,
          hp: maxHp,
          maxHp,
          isCore,
          hitFlash: 0
        });
      }
    }

    const totalMaxHp = bricks.reduce((sum, b) => sum + b.maxHp, 0);

    // Front protective wall standing in front of the pigs to block incoming bullets
    const wallOffsetX = isPlayer ? totalWidth / 2 + 26 : -totalWidth / 2 - 26;
    const wallSegments = [];
    const segCount = 4;
    const segH = 22;
    for (let s = 0; s < segCount; s++) {
      wallSegments.push({
        lx: wallOffsetX,
        ly: -12 - s * segH - segH / 2,
        w: 16,
        h: segH - 1.5,
        hp: isPlayer ? 55 : 35 + lvl * 12,
        maxHp: isPlayer ? 55 : 35 + lvl * 12,
        hitFlash: 0
      });
    }

    return {
      isPlayer,
      x: centerX,
      y: groundY,
      angle,
      width: totalWidth + 16,
      bricks,
      wallSegments,
      totalMaxHp,
      cannonOffset: {
        x: isPlayer ? totalWidth / 2 - 4 : -totalWidth / 2 + 4,
        y: -18 - rows * bh + 8
      },
      recoil: 0,
      scaredTimer: 0
    };
  }

  // Transform local castle point to world coordinates
  function castleLocalToWorld(castle, lx, ly) {
    const cos = Math.cos(castle.angle);
    const sin = Math.sin(castle.angle);
    return {
      x: castle.x + lx * cos - ly * sin,
      y: castle.y + lx * sin + ly * cos
    };
  }

  function getCannonWorldPos(castle) {
    return castleLocalToWorld(castle, castle.cannonOffset.x, castle.cannonOffset.y);
  }

  // Create 3 stacked multiplier gates above the hill: Top x10, Middle x8, Bottom x5
  function createGates(lvl) {
    const hillTopY = getTerrainY(W / 2);
    const amp = lvl >= 2 ? 10 : 5;
    const spd = 1.2 + Math.min(1.0, lvl * 0.12);

    return [
      {
        id: 1,
        baseX: W / 2,
        baseY: hillTopY - 210,
        x: W / 2,
        y: hillTopY - 210,
        w: 24,
        h: 62,
        multiplier: 10,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 0,
        flash: 0
      },
      {
        id: 2,
        baseX: W / 2,
        baseY: hillTopY - 130,
        x: W / 2,
        y: hillTopY - 130,
        w: 24,
        h: 66,
        multiplier: 8,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 0.6,
        flash: 0
      },
      {
        id: 3,
        baseX: W / 2,
        baseY: hillTopY - 48,
        x: W / 2,
        y: hillTopY - 48,
        w: 24,
        h: 70,
        multiplier: 5,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 1.2,
        flash: 0
      }
    ];
  }

  function startLevel(lvl) {
    level = lvl;
    gameState = 'playing';
    levelNumEl.textContent = level;
    modalOverlay.classList.add('hidden');

    playerCastle = createCastle(true, level);
    enemyCastle = createCastle(false, level);
    gates = createGates(level);
    projectiles = [];
    particles = [];
    floatingTexts = [];
    playerCooldown = 0;
    enemyFireTimer = Math.max(1.8, 3.4 - level * 0.15);
    updateHpUI();
  }

  function updateHpUI() {
    const calcRatio = (castle) => {
      const cur = castle.bricks.reduce((s, b) => s + Math.max(0, b.hp), 0);
      return Math.max(0, Math.min(1, cur / castle.totalMaxHp));
    };
    const pRatio = calcRatio(playerCastle);
    const eRatio = calcRatio(enemyCastle);

    playerHpFill.style.width = `${(pRatio * 100).toFixed(1)}%`;
    enemyHpFill.style.width = `${(eRatio * 100).toFixed(1)}%`;
    playerHpText.textContent = `${Math.ceil(pRatio * 100)}%`;
    enemyHpText.textContent = `${Math.ceil(eRatio * 100)}%`;
  }

  function triggerShake(intensity, duration = 0.16) {
    shakeIntensity = Math.max(shakeIntensity, intensity);
    shakeTime = Math.max(shakeTime, duration);
  }

  function spawnParticles(x, y, color, count = 10, speed = 140, size = 4) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (0.3 + Math.random() * 0.7) * speed;
      particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 30,
        life: 0.35 + Math.random() * 0.35,
        maxLife: 0.7,
        color,
        size: size * (0.6 + Math.random() * 0.8),
        gravity: 260
      });
    }
  }

  function spawnFloatingText(x, y, text, color = '#fde047') {
    floatingTexts.push({
      x,
      y,
      text,
      color,
      life: 0.9,
      maxLife: 0.9
    });
  }

  function firePlayerRocket() {
    if (gameState !== 'playing' || playerCooldown > 0) return;
    if (projectiles.length >= MAX_PROJECTILES) return;

    const pos = getCannonWorldPos(playerCastle);
    const vx = Math.cos(aimAngle) * aimPower;
    const vy = Math.sin(aimAngle) * aimPower;

    projectiles.push({
      x: pos.x + Math.cos(aimAngle) * 18,
      y: pos.y + Math.sin(aimAngle) * 18,
      vx,
      vy,
      fromPlayer: true,
      damage: 14,
      radius: 5.5,
      passedGates: new Set(),
      smokeTimer: 0
    });

    playerCastle.recoil = 8;
    playerCooldown = autoFire ? 0.32 : 0.28;
    spawnParticles(pos.x + Math.cos(aimAngle) * 18, pos.y + Math.sin(aimAngle) * 18, '#fde047', 6, 90, 3.5);
    window.soundFX.playLaunch(false);

    if (!hasFiredOnce) {
      hasFiredOnce = true;
      aimHint.classList.add('fade');
    }
  }

  function fireEnemyRocket() {
    if (gameState !== 'playing') return;
    if (projectiles.length >= MAX_PROJECTILES) return;

    const pos = getCannonWorldPos(enemyCastle);
    // Aim toward player castle with slight randomness
    const targetX = playerCastle.x + (Math.random() - 0.5) * 55;
    const targetY = playerCastle.y - 35;

    // Solve ballistic arc with fixed flight time
    const flightTime = 1.65 + Math.random() * 0.25;
    const vx = (targetX - pos.x) / flightTime;
    const vy = (targetY - pos.y - 0.5 * GRAVITY * flightTime * flightTime) / flightTime;

    projectiles.push({
      x: pos.x - 16,
      y: pos.y - 6,
      vx,
      vy,
      fromPlayer: false,
      damage: 10 + Math.floor(level * 1.5),
      radius: 6,
      passedGates: new Set(),
      smokeTimer: 0
    });

    enemyCastle.recoil = 8;
    window.soundFX.playLaunch(true);
  }

  // Handle multiplier gate split
  function splitProjectile(proj, gate) {
    gate.flash = 1.0;
    window.soundFX.playMultiply();
    spawnFloatingText(gate.x, gate.y - gate.h / 2 - 10, `x${gate.multiplier}!`, '#fde047');
    spawnParticles(proj.x, proj.y, '#facc15', 10, 120, 3.5);

    const availableSlots = Math.max(0, MAX_PROJECTILES - projectiles.length);
    const desiredExtra = gate.multiplier - 1;
    const actualExtra = Math.min(desiredExtra, SPLIT_VISUAL_CAP - 1, availableSlots);

    // Preserve total damage even when visually capped
    const totalSpawned = 1 + actualExtra;
    const damageScale = gate.multiplier / totalSpawned;
    proj.damage *= damageScale;

    const baseAngle = Math.atan2(proj.vy, proj.vx);
    const baseSpeed = Math.hypot(proj.vx, proj.vy);

    for (let i = 0; i < actualExtra; i++) {
      const spread = ((i + 1) / (actualExtra + 1) - 0.5) * 0.34;
      const spdJitter = 0.94 + Math.random() * 0.14;
      const a = baseAngle + spread;
      const spd = baseSpeed * spdJitter;

      const clone = {
        x: proj.x + (Math.random() - 0.5) * 8,
        y: proj.y + (Math.random() - 0.5) * 14,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        fromPlayer: proj.fromPlayer,
        damage: proj.damage,
        radius: 4.5,
        passedGates: new Set(proj.passedGates),
        smokeTimer: Math.random() * 0.05
      };
      projectiles.push(clone);
    }
  }

  // Check projectile vs castle protective wall & bricks
  function checkCastleCollision(proj, castle) {
    // Transform projectile into castle local space
    const dx = proj.x - castle.x;
    const dy = proj.y - castle.y;
    const cos = Math.cos(-castle.angle);
    const sin = Math.sin(-castle.angle);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    // 1. Check front protective wall first
    for (let i = castle.wallSegments.length - 1; i >= 0; i--) {
      const seg = castle.wallSegments[i];
      if (
        lx + proj.radius >= seg.lx - seg.w / 2 &&
        lx - proj.radius <= seg.lx + seg.w / 2 &&
        ly + proj.radius >= seg.ly - seg.h / 2 &&
        ly - proj.radius <= seg.ly + seg.h / 2
      ) {
        seg.hp -= proj.damage;
        seg.hitFlash = 1;
        const worldHit = castleLocalToWorld(castle, seg.lx, seg.ly);
        if (seg.hp <= 0) {
          castle.wallSegments.splice(i, 1);
          spawnParticles(worldHit.x, worldHit.y, '#94a3b8', 10, 140, 4);
          triggerShake(3, 0.14);
          window.soundFX.playExplosion(false);
        } else {
          spawnParticles(proj.x, proj.y, '#cbd5e1', 6, 95, 3);
          triggerShake(1.5, 0.07);
          window.soundFX.playExplosion(false);
        }
        return true;
      }
    }

    // 2. Check castle bricks
    for (let i = castle.bricks.length - 1; i >= 0; i--) {
      const b = castle.bricks[i];
      if (
        lx + proj.radius >= b.lx - b.w / 2 &&
        lx - proj.radius <= b.lx + b.w / 2 &&
        ly + proj.radius >= b.ly - b.h / 2 &&
        ly - proj.radius <= b.ly + b.h / 2
      ) {
        // Apply splash damage to nearby bricks slightly, full damage to hit brick
        b.hp -= proj.damage;
        b.hitFlash = 1;

        const worldHit = castleLocalToWorld(castle, b.lx, b.ly);
        const color = castle.isPlayer ? '#60a5fa' : '#f87171';

        if (b.hp <= 0) {
          castle.bricks.splice(i, 1);
          spawnParticles(worldHit.x, worldHit.y, color, 12, 160, 4.5);
          spawnParticles(worldHit.x, worldHit.y, '#fb923c', 8, 120, 4);
          triggerShake(b.isCore ? 7 : 3.5, 0.18);
          window.soundFX.playExplosion(b.isCore);
        } else {
          spawnParticles(proj.x, proj.y, '#fb923c', 5, 90, 3);
          triggerShake(1.8, 0.08);
          window.soundFX.playExplosion(false);
        }

        updateHpUI();
        checkWinLose();
        return true;
      }
    }
    return false;
  }

  function checkWinLose() {
    if (gameState !== 'playing') return;

    const enemyCoresLeft = enemyCastle.bricks.filter((b) => b.isCore).length;
    const playerBricksLeft = playerCastle.bricks.length;
    const playerCoresLeft = playerCastle.bricks.filter((b) => b.isCore).length;

    if (enemyCoresLeft === 0 || enemyCastle.bricks.length === 0) {
      gameState = 'won';
      window.soundFX.playVictory();
      showModal(true);
    } else if (playerBricksLeft === 0 || playerCoresLeft === 0) {
      gameState = 'lost';
      window.soundFX.playDefeat();
      showModal(false);
    }
  }

  function showModal(won) {
    modalOverlay.classList.remove('hidden');
    if (won) {
      modalIcon.textContent = '🐷🏆';
      modalTitle.textContent = `第 ${level} 關勝利！`;
      modalDesc.textContent = '紅豬堡壘已被轟飛，藍豬軍團大獲全勝！';
      modalPrimaryBtn.textContent = '下一關';
      modalPrimaryBtn.onclick = () => startLevel(level + 1);
    } else {
      modalIcon.textContent = '🐷💥';
      modalTitle.textContent = '藍豬堡壘淪陷';
      modalDesc.textContent = '上下調高低、左右調遠近，再幫小豬報仇一次！';
      modalPrimaryBtn.textContent = '再試一次';
      modalPrimaryBtn.onclick = () => startLevel(level);
    }
    modalSecondaryBtn.onclick = () => startLevel(1);
  }

  // Input handling (mouse + touch)
  function getCanvasPos(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * W,
      y: ((clientY - rect.top) / rect.height) * H
    };
  }

  function updateAimFromDrag() {
    // Up/Down controls height (angle), Left/Right controls distance (power)
    const normX = Math.max(0, Math.min(1, (dragCurrent.x - 60) / (W - 120)));
    const normY = Math.max(0, Math.min(1, (dragCurrent.y - 70) / (H - 140)));

    // Moving UP (smaller Y) -> steeper/higher angle (-76 deg); moving DOWN -> flatter (-12 deg)
    const minAngle = -Math.PI * 0.42;
    const maxAngle = -Math.PI * 0.07;
    aimAngle = minAngle + normY * (maxAngle - minAngle);

    // Moving RIGHT (larger X) -> farther (higher power); moving LEFT -> closer
    const minPower = 340;
    const maxPower = 880;
    aimPower = minPower + normX * (maxPower - minPower);
  }

  function onPointerDown(e) {
    if (gameState !== 'playing') return;
    window.soundFX.init();
    isDragging = true;
    const pos = getCanvasPos(e.clientX, e.clientY);
    dragStart = pos;
    dragCurrent = pos;
    updateAimFromDrag();
  }

  function onPointerMove(e) {
    if (!isDragging) return;
    dragCurrent = getCanvasPos(e.clientX, e.clientY);
    updateAimFromDrag();
  }

  function onPointerUp() {
    if (!isDragging) return;
    isDragging = false;
    if (!autoFire) {
      firePlayerRocket();
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    onPointerDown(e);
  });
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);

  // HUD buttons
  autofireBtn.addEventListener('click', () => {
    autoFire = !autoFire;
    autofireBtn.textContent = autoFire ? '連射: 開' : '連射: 關';
    autofireBtn.classList.toggle('active', autoFire);
  });

  muteBtn.addEventListener('click', () => {
    const muted = window.soundFX.toggleMute();
    muteBtn.textContent = muted ? '🔇' : '🔊';
  });

  restartBtn.addEventListener('click', () => {
    startLevel(level);
  });

  // Update loop
  function update(dt) {
    elapsed += dt;

    // Clouds
    for (const c of clouds) {
      c.x += c.speed * dt;
      if (c.x > W + 80) c.x = -80;
    }

    // Screen shake decay
    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
      if (shakeTime === 0) shakeIntensity = 0;
    }

    // Cooldowns & recoil & scared timers
    if (playerCooldown > 0) playerCooldown = Math.max(0, playerCooldown - dt);
    if (playerCastle.recoil > 0) playerCastle.recoil = Math.max(0, playerCastle.recoil - dt * 30);
    if (enemyCastle.recoil > 0) enemyCastle.recoil = Math.max(0, enemyCastle.recoil - dt * 30);
    if (playerCastle.scaredTimer > 0) playerCastle.scaredTimer = Math.max(0, playerCastle.scaredTimer - dt);
    if (enemyCastle.scaredTimer > 0) enemyCastle.scaredTimer = Math.max(0, enemyCastle.scaredTimer - dt);

    // Brick & wall hit flash decay
    for (const b of playerCastle.bricks) {
      if (b.hitFlash > 0) b.hitFlash = Math.max(0, b.hitFlash - dt * 6);
    }
    for (const b of enemyCastle.bricks) {
      if (b.hitFlash > 0) b.hitFlash = Math.max(0, b.hitFlash - dt * 6);
    }
    for (const w of playerCastle.wallSegments) {
      if (w.hitFlash > 0) w.hitFlash = Math.max(0, w.hitFlash - dt * 6);
    }
    for (const w of enemyCastle.wallSegments) {
      if (w.hitFlash > 0) w.hitFlash = Math.max(0, w.hitFlash - dt * 6);
    }

    // Auto-fire when holding screen
    if (gameState === 'playing' && autoFire && isDragging) {
      autoFireTimer -= dt;
      if (autoFireTimer <= 0) {
        firePlayerRocket();
        autoFireTimer = 0.34;
      }
    }

    // Enemy AI firing
    if (gameState === 'playing') {
      enemyFireTimer -= dt;
      if (enemyFireTimer <= 0) {
        fireEnemyRocket();
        enemyFireTimer = Math.max(1.5, 3.2 - level * 0.14) + Math.random() * 0.8;
      }
    }

    // Gates animation
    for (const g of gates) {
      g.y = g.baseY + Math.sin(elapsed * g.moveSpeed + g.phase) * g.moveAmpY;
      if (g.flash > 0) g.flash = Math.max(0, g.flash - dt * 4);
    }

    // Projectiles update
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      p.vy += GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Smoke trail
      p.smokeTimer -= dt;
      if (p.smokeTimer <= 0) {
        p.smokeTimer = projectiles.length > 80 ? 0.08 : 0.035;
        particles.push({
          x: p.x,
          y: p.y,
          vx: (Math.random() - 0.5) * 18,
          vy: (Math.random() - 0.5) * 18 - 10,
          life: 0.28,
          maxLife: 0.28,
          color: p.fromPlayer ? 'rgba(226,232,240,0.65)' : 'rgba(254,202,202,0.65)',
          size: p.radius * 0.75,
          gravity: -20
        });
      }

      // Check multiplier gates (for player projectiles)
      if (p.fromPlayer) {
        for (const g of gates) {
          if (
            !p.passedGates.has(g.id) &&
            p.x >= g.x - g.w / 2 - p.radius &&
            p.x <= g.x + g.w / 2 + p.radius &&
            p.y >= g.y - g.h / 2 &&
            p.y <= g.y + g.h / 2
          ) {
            p.passedGates.add(g.id);
            splitProjectile(p, g);
          }
        }
      }

      // Trigger scared expression on target castle when opposing projectile approaches
      const targetCastle = p.fromPlayer ? enemyCastle : playerCastle;
      const distToCastle = Math.hypot(p.x - targetCastle.x, p.y - (targetCastle.y - 50));
      const approaching = p.fromPlayer ? p.vx > 0 : p.vx < 0;
      if (approaching && distToCastle < 260) {
        targetCastle.scaredTimer = 0.45;
      }

      // Check castle collision
      if (checkCastleCollision(p, targetCastle)) {
        projectiles.splice(i, 1);
        continue;
      }

      // Check terrain collision
      if (p.x < -40 || p.x > W + 40 || p.y > H + 40) {
        projectiles.splice(i, 1);
        continue;
      }

      const groundY = getTerrainY(p.x);
      if (p.y + p.radius >= groundY) {
        spawnParticles(p.x, groundY, '#84cc16', 5, 80, 3);
        projectiles.splice(i, 1);
        continue;
      }
    }

    // Projectile-vs-Projectile mutual cancellation (player shots intercept enemy shots)
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p1 = projectiles[i];
      if (!p1 || p1.dead) continue;
      for (let j = i - 1; j >= 0; j--) {
        const p2 = projectiles[j];
        if (!p2 || p2.dead || p1.fromPlayer === p2.fromPlayer) continue;
        const dx = p1.x - p2.x;
        const dy = p1.y - p2.y;
        const hitDist = p1.radius + p2.radius + 5;
        if (dx * dx + dy * dy <= hitDist * hitDist) {
          p1.dead = true;
          p2.dead = true;
          const mx = (p1.x + p2.x) * 0.5;
          const my = (p1.y + p2.y) * 0.5;
          spawnParticles(mx, my, '#fde047', 10, 140, 4);
          spawnParticles(mx, my, '#ffffff', 6, 100, 3);
          spawnFloatingText(mx, my - 10, '抵銷!', '#ffffff');
          window.soundFX.playExplosion(false);
          triggerShake(2.2, 0.1);
          break;
        }
      }
    }
    for (let i = projectiles.length - 1; i >= 0; i--) {
      if (projectiles[i].dead) projectiles.splice(i, 1);
    }

    // Particles update
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      pt.vy += pt.gravity * dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
    }

    // Floating texts update
    for (let i = floatingTexts.length - 1; i >= 0; i--) {
      const ft = floatingTexts[i];
      ft.life -= dt;
      ft.y -= 42 * dt;
      if (ft.life <= 0) floatingTexts.splice(i, 1);
    }
  }

  // Drawing helpers
  function drawBackground() {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0ea5e9');
    sky.addColorStop(0.55, '#7dd3fc');
    sky.addColorStop(1, '#bae6fd');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Sun glow
    const sunGrad = ctx.createRadialGradient(W * 0.78, 130, 10, W * 0.78, 130, 110);
    sunGrad.addColorStop(0, 'rgba(254, 240, 138, 0.9)');
    sunGrad.addColorStop(1, 'rgba(254, 240, 138, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(W * 0.78, 130, 110, 0, Math.PI * 2);
    ctx.fill();

    // Clouds
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    for (const c of clouds) {
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(c.scale, c.scale);
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.arc(20, -6, 26, 0, Math.PI * 2);
      ctx.arc(44, 0, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Distant silhouette hills
    ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 20) {
      const y = 390 - Math.sin(x * 0.01) * 35 - Math.cos(x * 0.022) * 18;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();
  }

  function drawTerrain() {
    // Earth body
    const earthGrad = ctx.createLinearGradient(0, 290, 0, H);
    earthGrad.addColorStop(0, '#78350f');
    earthGrad.addColorStop(0.5, '#451a03');
    earthGrad.addColorStop(1, '#271204');

    ctx.fillStyle = earthGrad;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 6) {
      ctx.lineTo(x, getTerrainY(x));
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    // Thick green grass top
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let x = 0; x <= W; x += 6) {
      const y = getTerrainY(x) + 4;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 6) {
      const y = getTerrainY(x) + 11;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawCastle(castle) {
    ctx.save();
    ctx.translate(castle.x, castle.y);
    ctx.rotate(castle.angle);

    // Wheels
    const wheelCount = 3;
    const span = castle.width - 20;
    for (let i = 0; i < wheelCount; i++) {
      const wx = -span / 2 + (span / (wheelCount - 1)) * i;
      const wy = -6;
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(wx, wy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.arc(wx, wy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Wooden/metal chassis platform
    ctx.fillStyle = castle.isPlayer ? '#1d4ed8' : '#991b1b';
    ctx.fillRect(-castle.width / 2, -19, castle.width, 9);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-castle.width / 2, -19, castle.width, 9);

    // Bricks
    for (const b of castle.bricks) {
      const hpRatio = Math.max(0, b.hp / b.maxHp);
      let fill;
      if (b.hitFlash > 0.1) {
        fill = '#ffffff';
      } else if (b.isCore) {
        fill = castle.isPlayer ? '#38bdf8' : '#fbbf24';
      } else {
        fill = castle.isPlayer ? '#2563eb' : '#dc2626';
      }

      ctx.fillStyle = fill;
      ctx.fillRect(b.lx - b.w / 2, b.ly - b.h / 2, b.w, b.h);

      // Highlight bevel
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(b.lx - b.w / 2, b.ly - b.h / 2, b.w, 3);

      // Core emblem
      if (b.isCore) {
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.arc(b.lx, b.ly, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(b.lx, b.ly, 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cracks when damaged
      if (hpRatio < 0.65) {
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(b.lx - 4, b.ly - 4);
        ctx.lineTo(b.lx + 1, b.ly + 1);
        ctx.lineTo(b.lx + 5, b.ly - 2);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(15, 23, 42, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(b.lx - b.w / 2, b.ly - b.h / 2, b.w, b.h);
    }

    // Cannon turret
    const cx = castle.cannonOffset.x;
    const cy = castle.cannonOffset.y;
    ctx.save();
    ctx.translate(cx, cy);
    const localAim = castle.isPlayer
      ? aimAngle - castle.angle
      : Math.PI + 0.45 - castle.angle;
    ctx.rotate(localAim);

    // Barrel
    const recoilX = -castle.recoil;
    ctx.fillStyle = '#334155';
    ctx.fillRect(recoilX, -5.5, 24, 11);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(recoilX, -5.5, 24, 11);

    // Muzzle ring
    ctx.fillStyle = castle.isPlayer ? '#38bdf8' : '#f87171';
    ctx.fillRect(recoilX + 20, -6.5, 5, 13);
    ctx.restore();

    // Cannon base
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();

    // Guardian Pigs defending their castle!
    const isScared = castle.scaredTimer > 0;
    const facing = castle.isPlayer ? 1 : -1;
    const bandColor = castle.isPlayer ? '#2563eb' : '#dc2626';

    // 1. Commander Pig perched behind the cannon
    const pigX = castle.isPlayer ? -10 : 10;
    const pigY = castle.cannonOffset.y - 14 - castle.recoil * 0.45;
    drawAngryPig(ctx, pigX, pigY, 17, {
      facing,
      bandColor,
      showBand: true,
      scared: isScared
    });

    // 2. Little Guard Pigs with shields defending the front & back of the castle
    const drawGuardShield = (sx, sy) => {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.fillStyle = castle.isPlayer ? '#3b82f6' : '#ef4444';
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-6, -9, 12, 18, 4);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };

    const guard1X = castle.isPlayer ? castle.width / 2 - 4 : -castle.width / 2 + 4;
    const guard1Y = -30;
    drawAngryPig(ctx, guard1X, guard1Y, 11.5, {
      facing,
      bandColor,
      showBand: true,
      scared: isScared
    });
    drawGuardShield(guard1X + facing * 10, guard1Y + 2);

    const guard2X = castle.isPlayer ? -castle.width / 2 + 10 : castle.width / 2 - 10;
    const guard2Y = castle.cannonOffset.y + 4;
    drawAngryPig(ctx, guard2X, guard2Y, 12, {
      facing,
      bandColor,
      showBand: true,
      scared: isScared
    });

    // 3. Front Protective Wall (blocks incoming bullets in front of the pigs)
    for (const seg of castle.wallSegments) {
      const hpRatio = Math.max(0, seg.hp / seg.maxHp);
      ctx.fillStyle = seg.hitFlash > 0.1
        ? '#ffffff'
        : castle.isPlayer ? '#64748b' : '#7f1d1d';
      ctx.fillRect(seg.lx - seg.w / 2, seg.ly - seg.h / 2, seg.w, seg.h);

      // Metallic rim & team stripe
      ctx.fillStyle = castle.isPlayer ? '#38bdf8' : '#f87171';
      ctx.fillRect(
        seg.lx + (castle.isPlayer ? seg.w / 2 - 4 : -seg.w / 2),
        seg.ly - seg.h / 2 + 2,
        4,
        seg.h - 4
      );

      // Cracks when damaged
      if (hpRatio < 0.65) {
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(seg.lx - 4, seg.ly - 5);
        ctx.lineTo(seg.lx + 2, seg.ly + 1);
        ctx.lineTo(seg.lx - 2, seg.ly + 6);
        ctx.stroke();
      }

      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(seg.lx - seg.w / 2, seg.ly - seg.h / 2, seg.w, seg.h);
    }

    ctx.restore();
  }

  // Draw a cute yet fierce (or panicked/scared!) Angry Pig character
  function drawAngryPig(c, x, y, r, opts = {}) {
    const facing = opts.facing ?? 1;
    const bandColor = opts.bandColor || '#2563eb';
    const showBand = opts.showBand ?? true;
    const scared = opts.scared ?? false;

    c.save();
    // Slight nervous tremor when scared
    const jitterX = scared ? (Math.random() - 0.5) * 2.2 : 0;
    const jitterY = scared ? (Math.random() - 0.5) * 2.2 : 0;
    c.translate(x + jitterX, y + jitterY);
    if (facing < 0) c.scale(-1, 1);

    // Cute pig ears
    const drawEar = (ex, ey, rot) => {
      c.save();
      c.translate(ex, ey);
      c.rotate(rot);
      c.fillStyle = '#f9a8d4';
      c.strokeStyle = '#831843';
      c.lineWidth = Math.max(1, r * 0.1);
      c.beginPath();
      c.moveTo(-r * 0.3, r * 0.15);
      c.quadraticCurveTo(0, -r * 0.55, r * 0.3, r * 0.15);
      c.closePath();
      c.fill();
      c.stroke();

      c.fillStyle = '#f472b6';
      c.beginPath();
      c.moveTo(-r * 0.16, r * 0.08);
      c.quadraticCurveTo(0, -r * 0.28, r * 0.16, r * 0.08);
      c.closePath();
      c.fill();
      c.restore();
    };
    drawEar(-r * 0.62, -r * 0.68, scared ? -0.7 : -0.45);
    drawEar(r * 0.52, -r * 0.72, scared ? 0.65 : 0.38);

    // Chubby round head
    const bodyGrad = c.createRadialGradient(-r * 0.2, -r * 0.25, r * 0.1, 0, 0, r);
    bodyGrad.addColorStop(0, '#fbcfe8');
    bodyGrad.addColorStop(0.75, '#f9a8d4');
    bodyGrad.addColorStop(1, '#f472b6');
    c.fillStyle = bodyGrad;
    c.beginPath();
    c.arc(0, 0, r, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#831843';
    c.lineWidth = Math.max(1.2, r * 0.1);
    c.stroke();

    // Battle headband (blue vs red)
    if (showBand) {
      c.fillStyle = bandColor;
      c.beginPath();
      c.arc(0, 0, r * 0.98, Math.PI * 1.12, Math.PI * 1.88);
      c.lineTo(r * 0.85, -r * 0.28);
      c.quadraticCurveTo(0, -r * 0.52, -r * 0.85, -r * 0.28);
      c.closePath();
      c.fill();

      // Fluttering headband knot tails at back
      c.strokeStyle = bandColor;
      c.lineWidth = Math.max(2, r * 0.2);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-r * 0.85, -r * 0.32);
      c.lineTo(-r * 1.32, -r * 0.52);
      c.moveTo(-r * 0.85, -r * 0.26);
      c.lineTo(-r * 1.28, -r * 0.14);
      c.stroke();
    }

    // Rosy cute cheeks
    c.fillStyle = 'rgba(244, 63, 94, 0.35)';
    c.beginPath();
    c.ellipse(-r * 0.48, r * 0.25, r * 0.22, r * 0.13, 0, 0, Math.PI * 2);
    c.ellipse(r * 0.58, r * 0.25, r * 0.2, r * 0.12, 0, 0, Math.PI * 2);
    c.fill();

    // Eyes
    const drawEye = (ex, ey) => {
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(ex, ey, scared ? r * 0.27 : r * 0.22, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#1e293b';
      c.lineWidth = Math.max(1, r * 0.06);
      c.stroke();

      // Tiny shocked pupils when scared, normal fierce pupils otherwise
      c.fillStyle = '#0f172a';
      c.beginPath();
      c.arc(ex + r * 0.05, ey, scared ? r * 0.07 : r * 0.12, 0, Math.PI * 2);
      c.fill();

      if (!scared) {
        c.fillStyle = '#ffffff';
        c.beginPath();
        c.arc(ex + r * 0.08, ey - r * 0.05, r * 0.045, 0, Math.PI * 2);
        c.fill();
      }
    };
    drawEye(-r * 0.24, -r * 0.1);
    drawEye(r * 0.36, -r * 0.1);

    if (scared) {
      // Worried/panicked raised eyebrows
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(1.6, r * 0.13);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-r * 0.5, -r * 0.32);
      c.lineTo(-r * 0.1, -r * 0.44);
      c.moveTo(r * 0.6, -r * 0.32);
      c.lineTo(r * 0.2, -r * 0.44);
      c.stroke();

      // Blue sweat drop on forehead
      c.fillStyle = '#38bdf8';
      c.beginPath();
      c.moveTo(-r * 0.62, -r * 0.42);
      c.quadraticCurveTo(-r * 0.76, -r * 0.16, -r * 0.62, -r * 0.16);
      c.quadraticCurveTo(-r * 0.48, -r * 0.16, -r * 0.62, -r * 0.42);
      c.fill();
    } else {
      // Fierce V-shaped angry eyebrows
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(2, r * 0.18);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-r * 0.52, -r * 0.36);
      c.lineTo(-r * 0.04, -r * 0.18);
      c.moveTo(r * 0.62, -r * 0.36);
      c.lineTo(r * 0.16, -r * 0.18);
      c.stroke();
    }

    // Cute big pig snout
    c.fillStyle = '#f472b6';
    c.strokeStyle = '#831843';
    c.lineWidth = Math.max(1, r * 0.08);
    c.beginPath();
    c.ellipse(r * 0.1, r * 0.2, r * 0.34, r * 0.23, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Nostrils
    c.fillStyle = '#831843';
    c.beginPath();
    c.ellipse(r * 0.0, r * 0.2, r * 0.065, r * 0.095, 0, 0, Math.PI * 2);
    c.ellipse(r * 0.2, r * 0.2, r * 0.065, r * 0.095, 0, 0, Math.PI * 2);
    c.fill();

    if (scared) {
      // Panicked open O-shaped screaming mouth
      c.fillStyle = '#881337';
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(1.2, r * 0.08);
      c.beginPath();
      c.ellipse(r * 0.08, r * 0.56, r * 0.18, r * 0.14, 0, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    } else {
      // Fierce little fanged mouth
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(1.2, r * 0.09);
      c.beginPath();
      c.moveTo(-r * 0.18, r * 0.54);
      c.quadraticCurveTo(r * 0.08, r * 0.42, r * 0.34, r * 0.54);
      c.stroke();

      // Tiny cute fang
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.moveTo(r * 0.18, r * 0.49);
      c.lineTo(r * 0.24, r * 0.38);
      c.lineTo(r * 0.3, r * 0.51);
      c.closePath();
      c.fill();
    }

    c.restore();
  }

  function drawGates() {
    for (const g of gates) {
      ctx.save();
      ctx.translate(g.x, g.y);

      const pulse = 0.75 + 0.25 * Math.sin(elapsed * 5);

      // Outer golden glow
      ctx.shadowColor = '#facc15';
      ctx.shadowBlur = 18 + g.flash * 20;

      // Energy field
      const grad = ctx.createLinearGradient(0, -g.h / 2, 0, g.h / 2);
      grad.addColorStop(0, 'rgba(250, 204, 21, 0.2)');
      grad.addColorStop(0.5, `rgba(253, 224, 71, ${0.55 + g.flash * 0.4})`);
      grad.addColorStop(1, 'rgba(250, 204, 21, 0.2)');

      ctx.fillStyle = grad;
      ctx.fillRect(-g.w / 2, -g.h / 2, g.w, g.h);

      // Frame posts
      ctx.strokeStyle = g.flash > 0.1 ? '#ffffff' : `rgba(254, 240, 138, ${pulse})`;
      ctx.lineWidth = 3;
      ctx.strokeRect(-g.w / 2, -g.h / 2, g.w, g.h);

      // Top & bottom emitter caps
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ca8a04';
      ctx.fillRect(-g.w / 2 - 4, -g.h / 2 - 6, g.w + 8, 8);
      ctx.fillRect(-g.w / 2 - 4, g.h / 2 - 2, g.w + 8, 8);

      // Multiplier label badge
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.roundRect(-24, -14, 48, 28, 8);
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#fde047';
      ctx.font = '900 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`x${g.multiplier}`, 0, 1);

      ctx.restore();
    }
  }

  function drawAimPreview() {
    if (!isDragging || gameState !== 'playing') return;

    const start = getCannonWorldPos(playerCastle);
    const vx = Math.cos(aimAngle) * aimPower;
    const vy = Math.sin(aimAngle) * aimPower;

    ctx.save();
    for (let i = 1; i <= 22; i++) {
      const t = i * 0.055;
      const px = start.x + vx * t;
      const py = start.y + vy * t + 0.5 * GRAVITY * t * t;
      if (py > getTerrainY(px)) break;

      const alpha = Math.max(0.15, 1 - i / 24);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2, 4.5 - i * 0.1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawProjectiles() {
    for (const p of projectiles) {
      const angle = Math.atan2(p.vy, p.vx);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(angle);

      // Flame tail
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(-p.radius * 1.1, -3);
      ctx.lineTo(-p.radius * 2.6, 0);
      ctx.lineTo(-p.radius * 1.1, 3);
      ctx.closePath();
      ctx.fill();

      // Flying Angry Pig face (compact for performance when many are on screen)
      const r = p.radius * 1.25;
      ctx.fillStyle = p.fromPlayer ? '#f9a8d4' : '#fca5a5';
      ctx.strokeStyle = p.fromPlayer ? '#1d4ed8' : '#b91c1c';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Tiny ears
      ctx.fillStyle = p.fromPlayer ? '#f472b6' : '#f87171';
      ctx.beginPath();
      ctx.arc(-r * 0.55, -r * 0.78, r * 0.32, 0, Math.PI * 2);
      ctx.arc(r * 0.35, -r * 0.82, r * 0.32, 0, Math.PI * 2);
      ctx.fill();

      // Snout
      ctx.fillStyle = '#f472b6';
      ctx.beginPath();
      ctx.ellipse(r * 0.25, r * 0.18, r * 0.36, r * 0.24, 0, 0, Math.PI * 2);
      ctx.fill();

      // Angry V-eyebrows
      ctx.strokeStyle = '#4c0519';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-r * 0.35, -r * 0.38);
      ctx.lineTo(r * 0.1, -r * 0.12);
      ctx.moveTo(r * 0.55, -r * 0.38);
      ctx.lineTo(r * 0.2, -r * 0.12);
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawParticles() {
    for (const pt of particles) {
      const alpha = Math.max(0, pt.life / pt.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawFloatingTexts() {
    ctx.save();
    ctx.font = '900 18px sans-serif';
    ctx.textAlign = 'center';
    for (const ft of floatingTexts) {
      const alpha = Math.max(0, ft.life / ft.maxLife);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      ctx.strokeText(ft.text, ft.x, ft.y);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }

  function render() {
    ctx.save();
    if (shakeTime > 0) {
      const sx = (Math.random() - 0.5) * shakeIntensity * 2;
      const sy = (Math.random() - 0.5) * shakeIntensity * 2;
      ctx.translate(sx, sy);
    }

    drawBackground();
    drawTerrain();
    drawGates();
    drawCastle(playerCastle);
    drawCastle(enemyCastle);
    drawAimPreview();
    drawProjectiles();
    drawParticles();
    drawFloatingTexts();

    ctx.restore();
  }

  // Main loop
  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.04, (now - lastTime) / 1000);
    lastTime = now;

    update(dt);
    render();
    requestAnimationFrame(loop);
  }

  startLevel(1);
  requestAnimationFrame(loop);
})();
