(() => {
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');

  // Dynamic logical resolution (1:1 aspect ratio, zero stretching in portrait or landscape)
  let W = 960;
  let H = 540;

  // Physics & limits (ultra-lightweight for cool PC & smooth 60fps mobile)
  const GRAVITY = 420;
  const MAX_PROJECTILES = 90;
  const SPLIT_VISUAL_CAP = 50;

  // DOM elements
  const levelNumEl = document.getElementById('level-num');
  const playerHpFill = document.getElementById('player-hp-fill');
  const enemyHpFill = document.getElementById('enemy-hp-fill');
  const playerHpText = document.getElementById('player-hp-text');
  const enemyHpText = document.getElementById('enemy-hp-text');
  const autofireBtn = document.getElementById('autofire-btn');
  const avatarBtn = document.getElementById('avatar-btn');
  const muteBtn = document.getElementById('mute-btn');
  const fullscreenBtn = document.getElementById('fullscreen-btn');
  const restartBtn = document.getElementById('restart-btn');
  const aimHint = document.getElementById('aim-hint');
  const modalOverlay = document.getElementById('modal-overlay');
  const modalIcon = document.getElementById('modal-icon');
  const modalTitle = document.getElementById('modal-title');
  const modalDesc = document.getElementById('modal-desc');
  const modalPrimaryBtn = document.getElementById('modal-primary-btn');
  const modalSecondaryBtn = document.getElementById('modal-secondary-btn');
  const avatarModal = document.getElementById('avatar-modal');
  const playerAvatarInput = document.getElementById('player-avatar-input');
  const enemyAvatarInput = document.getElementById('enemy-avatar-input');
  const avatarResetBtn = document.getElementById('avatar-reset-btn');
  const avatarCloseBtn = document.getElementById('avatar-close-btn');

  // Custom Q-version photo avatars & offscreen sprite/background caches
  const customAvatars = { player: null, enemy: null };
  const spriteCache = {};
  let bgCache = null;

  function invalidatePigSprites() {
    for (const k of Object.keys(spriteCache)) delete spriteCache[k];
  }

  function loadStoredAvatar(key, targetProp) {
    try {
      const dataUrl = localStorage.getItem(key);
      if (dataUrl) {
        const img = new Image();
        img.onload = () => {
          customAvatars[targetProp] = img;
          invalidatePigSprites();
        };
        img.src = dataUrl;
      }
    } catch (_) {}
  }
  loadStoredAvatar('angryPig_playerAvatar', 'player');
  loadStoredAvatar('angryPig_enemyAvatar', 'enemy');

  function handleAvatarFile(file, storageKey, targetProp) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const rawImg = new Image();
      rawImg.onload = () => {
        // Center-crop to 160x160 square for crisp, fast Q-version rendering
        const size = 160;
        const off = document.createElement('canvas');
        off.width = size;
        off.height = size;
        const octx = off.getContext('2d');
        const minSide = Math.min(rawImg.width, rawImg.height);
        const sx = (rawImg.width - minSide) / 2;
        const sy = (rawImg.height - minSide) / 2;
        octx.drawImage(rawImg, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = off.toDataURL('image/jpeg', 0.85);

        const finalImg = new Image();
        finalImg.onload = () => {
          customAvatars[targetProp] = finalImg;
          invalidatePigSprites();
        };
        finalImg.src = dataUrl;
        try { localStorage.setItem(storageKey, dataUrl); } catch (_) {}
      };
      rawImg.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Resize canvas with DPR and match container aspect ratio (1:1 square pixels)
  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const prevW = W;
    const prevH = H;
    const aspect = rect.width / rect.height;
    if (aspect >= 1) {
      // Landscape: keep height 540 so gates/hill always fit vertically
      H = 540;
      W = Math.max(760, Math.round(540 * aspect));
    } else {
      // Portrait: keep width 700 so castles & pigs stay large and crisp, extend sky upward
      W = 700;
      H = Math.max(540, Math.round(700 / aspect));
    }

    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const dpr = Math.min(window.devicePixelRatio || 1, isTouch ? 1 : 1.25);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bgCache = null; // Rebuild static night sky & castle interior cache on resize

    // CRITICAL: Rebuild terrain heightmap whenever logical W/H changes (e.g. Portrait -> Landscape rotation!)
    if (terrainHeights.length === 0 || prevW !== W || prevH !== H) {
      initTerrain();
    }

    // Re-anchor castles, gates, dragon & camera on orientation/resize change
    if (playerCastle && enemyCastle) {
      playerCastle.x = getCastleX(true);
      playerCastle.y = getTerrainY(playerCastle.x);
      playerCastle.angle = getTerrainSlopeAngle(playerCastle.x) * 0.6;

      enemyCastle.x = getCastleX(false);
      enemyCastle.y = getTerrainY(enemyCastle.x);
      enemyCastle.angle = getTerrainSlopeAngle(enemyCastle.x) * 0.6;
    }
    if (gates.length === 3) {
      const hillTopY = getTerrainY(W / 2);
      const offsets = [-126, -76, -26];
      gates.forEach((g, idx) => {
        g.baseX = W / 2;
        g.x = W / 2;
        g.baseY = hillTopY + offsets[idx];
      });
    }
    if (dragon) {
      dragon.y = Math.max(34, getLightningCeilingY() - 6);
    }
    if (camera) {
      camera.x = W / 2;
      camera.y = H / 2;
      camera.targetX = W / 2;
      camera.targetY = H / 2;
    }
  }

  function getCastleX(isPlayer) {
    // Keep tanks & all 10 pigs well clear of bottom-left D-Pad and bottom-right Fire button on mobile landscape
    const margin = Math.min(235, Math.max(160, W * 0.21));
    return isPlayer ? margin : W - margin - 20;
  }

  // Destructible tall mountain heightmap
  const TERRAIN_STEP = 4;
  const TERRAIN_MIN_X = -400;
  let terrainHeights = [];
  let terrainBaseY = H - 68;

  function initTerrain() {
    terrainBaseY = H - 68;
    const hillHeight = W < 800 ? 235 : 265; // Super tall mountain!
    const center = W / 2;
    const sigma = Math.min(155, W * 0.155);
    const maxX = Math.max(W + 400, 2000);
    const count = Math.ceil((maxX - TERRAIN_MIN_X) / TERRAIN_STEP) + 1;
    terrainHeights = new Array(count);
    for (let i = 0; i < count; i++) {
      const x = TERRAIN_MIN_X + i * TERRAIN_STEP;
      const dx = x - center;
      terrainHeights[i] = terrainBaseY - hillHeight * Math.exp(-(dx * dx) / (2 * sigma * sigma));
    }
  }

  function getTerrainY(x) {
    if (terrainHeights.length === 0) return H - 68;
    const fIdx = (x - TERRAIN_MIN_X) / TERRAIN_STEP;
    const idx = Math.floor(fIdx);
    if (idx < 0) return terrainHeights[0];
    if (idx >= terrainHeights.length - 1) return terrainHeights[terrainHeights.length - 1];
    const t = fIdx - idx;
    return terrainHeights[idx] * (1 - t) + terrainHeights[idx + 1] * t;
  }

  function carveTerrain(hitX, radius = 26, depth = 30) {
    const startIdx = Math.max(0, Math.floor((hitX - radius - TERRAIN_MIN_X) / TERRAIN_STEP));
    const endIdx = Math.min(terrainHeights.length - 1, Math.ceil((hitX + radius - TERRAIN_MIN_X) / TERRAIN_STEP));
    for (let i = startIdx; i <= endIdx; i++) {
      const x = TERRAIN_MIN_X + i * TERRAIN_STEP;
      const dist = Math.abs(x - hitX);
      if (dist < radius) {
        const factor = Math.sqrt(1 - (dist / radius) * (dist / radius));
        terrainHeights[i] = Math.min(terrainBaseY, terrainHeights[i] + depth * factor);
      }
    }
  }

  function getTerrainSlopeAngle(x) {
    const eps = 2;
    const dy = getTerrainY(x + eps) - getTerrainY(x - eps);
    return Math.atan2(dy, eps * 2);
  }

  // Game state
  let level = 1;
  let gameState = 'playing'; // 'playing' | 'rescuing' | 'won' | 'lost'
  let rescuePhase = 'driving'; // 'driving' | 'walking' | 'freed'
  let rescueTimer = 0;
  let princessRescued = false;
  let heroPigActive = false;
  let heroPigX = 0;
  let heroPigY = 0;
  let heroStepTimer = 0;
  let heroStepCount = 0;
  let turnBasedMode = true; // default: cinematic turn-by-turn camera tracking
  let turn = 'player'; // 'player' | 'enemy'
  let turnPhase = 'aiming'; // 'aiming' | 'flying' | 'reaction'
  let reactionTimer = 0;
  let enemyThinkTimer = 0.75;
  let volleySplit = false;
  let volleyHitCastle = false;

  let autoFire = false;
  let autoFireTimer = 0;
  let playerCooldown = 0;
  let enemyFireTimer = 2.8;
  let shakeTime = 0;
  let shakeIntensity = 0;
  let elapsed = 0;
  let lightningTimer = 2.8;
  let lightningFlash = 0;
  let lightningBolts = [];
  const dragon = {
    alive: false,
    x: W * 0.5,
    y: 42,
    vx: 105,
    facing: 1,
    hp: 90,
    maxHp: 90,
    hitFlash: 0,
    attackTimer: 0
  };
  let dragonCamTimer = 0;
  let dragonFireBeams = [];

  // Cinematic camera
  const camera = {
    x: W / 2,
    y: H / 2,
    zoom: 1,
    targetX: W / 2,
    targetY: H / 2,
    targetZoom: 1
  };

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
  let dragStartAngle = -Math.PI / 3;
  let dragStartPower = 560;
  let aimAngle = -Math.PI / 3;
  let aimPower = 560;
  let hasFiredOnce = false;
  const dpadState = { up: false, down: false, left: false, right: false, tankBack: false, tankFwd: false };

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
    const centerX = getCastleX(isPlayer);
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
          ? isCore ? 65 + lvl * 12 : 32 + lvl * 6
          : isCore ? 45 + lvl * 16 : 18 + lvl * 7;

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

    return {
      isPlayer,
      x: centerX,
      y: groundY,
      angle,
      width: totalWidth + 16,
      bricks,
      totalMaxHp,
      cannonOffset: {
        x: isPlayer ? totalWidth / 2 - 4 : -totalWidth / 2 + 4,
        y: -18 - rows * bh + 8
      },
      recoil: 0,
      scaredTimer: 0,
      laughTimer: 0,
      maxPigs: 10,
      pigsLeft: 10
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

  // Create 3 stacked multiplier gates above the super-tall mountain: Top x100, Middle x20, Bottom x5 (full pace from Level 1!)
  function createGates(lvl) {
    const hillTopY = getTerrainY(W / 2);
    const amp = 6;
    const spd = 1.4 + Math.min(0.8, (lvl - 1) * 0.12);

    return [
      {
        id: 1,
        baseX: W / 2,
        baseY: hillTopY - 126,
        x: W / 2,
        y: hillTopY - 126,
        w: 24,
        h: 42,
        multiplier: 100,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 0,
        flash: 0
      },
      {
        id: 2,
        baseX: W / 2,
        baseY: hillTopY - 76,
        x: W / 2,
        y: hillTopY - 76,
        w: 24,
        h: 44,
        multiplier: 20,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 0.6,
        flash: 0
      },
      {
        id: 3,
        baseX: W / 2,
        baseY: hillTopY - 26,
        x: W / 2,
        y: hillTopY - 26,
        w: 24,
        h: 46,
        multiplier: 5,
        moveAmpY: amp,
        moveSpeed: spd,
        phase: 1.2,
        flash: 0
      }
    ];
  }

  function getLightningCeilingY() {
    const hillTopY = getTerrainY(W / 2);
    return Math.max(46, hillTopY - 166);
  }

  function setTurnHint(text) {
    if (!aimHint) return;
    aimHint.classList.remove('fade');
    aimHint.textContent = text;
  }

  function startLevel(lvl) {
    level = lvl;
    gameState = 'playing';
    rescuePhase = 'driving';
    rescueTimer = 0;
    princessRescued = false;
    heroPigActive = false;
    levelNumEl.textContent = level;
    modalOverlay.classList.add('hidden');

    initTerrain();
    playerCastle = createCastle(true, level);
    enemyCastle = createCastle(false, level);
    gates = createGates(level);
    projectiles = [];
    particles = [];
    floatingTexts = [];
    dragonFireBeams = [];
    dragonCamTimer = 0;

    // Flying Dragon appears from Level 2 onwards!
    dragon.alive = level >= 2;
    dragon.maxHp = 85 + Math.max(0, level - 2) * 35;
    dragon.hp = dragon.maxHp;
    dragon.x = W * 0.5;
    dragon.y = Math.max(32, getLightningCeilingY() - 6);
    dragon.hitFlash = 0;
    dragon.attackTimer = 0;

    playerCooldown = 0;
    enemyFireTimer = Math.max(1.8, 3.4 - level * 0.15);

    turn = 'player';
    turnPhase = 'aiming';
    reactionTimer = 0;
    enemyThinkTimer = 0.8;
    volleySplit = false;
    volleyHitCastle = false;
    camera.x = W / 2;
    camera.y = H / 2;
    camera.zoom = 1;
    camera.targetX = W / 2;
    camera.targetY = H / 2;
    camera.targetZoom = 1;

    setTurnHint(
      turnBasedMode
        ? '🔵 藍豬回合：上下調高低、左右調遠近，放手發射！'
        : '⚡ 連射模式：按住畫面即可自動連射！'
    );
    updateHpUI();
  }

  function updateHpUI() {
    const updateCastlePigs = (castle) => {
      const cur = castle.bricks.reduce((s, b) => s + Math.max(0, b.hp), 0);
      const ratio = Math.max(0, Math.min(1, cur / castle.totalMaxHp));
      const newPigs = cur <= 0 ? 0 : Math.max(1, Math.ceil(ratio * castle.maxPigs));
      if (newPigs < castle.pigsLeft) {
        const lost = castle.pigsLeft - newPigs;
        spawnFloatingText(castle.x, castle.y - 95, `-${lost} 隻豬!`, castle.isPlayer ? '#60a5fa' : '#f87171');
        window.soundFX.playPigSqueal();
      }
      castle.pigsLeft = newPigs;
      return ratio;
    };
    const pRatio = updateCastlePigs(playerCastle);
    const eRatio = updateCastlePigs(enemyCastle);

    playerHpFill.style.width = `${(pRatio * 100).toFixed(1)}%`;
    enemyHpFill.style.width = `${(eRatio * 100).toFixed(1)}%`;
    playerHpText.textContent = `${playerCastle.pigsLeft}隻 (${Math.ceil(pRatio * 100)}%)`;
    enemyHpText.textContent = `${enemyCastle.pigsLeft}隻 (${Math.ceil(eRatio * 100)}%)`;
  }

  function triggerShake(intensity, duration = 0.16) {
    shakeIntensity = Math.max(shakeIntensity, intensity);
    shakeTime = Math.max(shakeTime, duration);
  }

  function spawnParticles(x, y, color, count = 10, speed = 140, size = 4) {
    if (particles.length > 60) return;
    const actualCount = Math.min(count, 65 - particles.length);
    for (let i = 0; i < actualCount; i++) {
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
    if (turnBasedMode && (turn !== 'player' || turnPhase !== 'aiming')) return;
    if (projectiles.length >= MAX_PROJECTILES) return;

    const count = Math.max(1, playerCastle.pigsLeft);
    const pos = getCannonWorldPos(playerCastle);

    for (let k = 0; k < count; k++) {
      if (projectiles.length >= MAX_PROJECTILES) break;
      const spread = count > 1 ? ((k / (count - 1)) - 0.5) * 0.08 : 0;
      const spdFactor = count > 1 ? 0.96 + (k / (count - 1)) * 0.08 : 1;
      const a = aimAngle + spread;
      const spd = aimPower * spdFactor;

      projectiles.push({
        x: pos.x + Math.cos(a) * 18 - k * 2,
        y: pos.y + Math.sin(a) * 18,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        fromPlayer: true,
        damage: 6.5,
        radius: 5.5,
        passedGates: new Set(),
        smokeTimer: k * 0.02
      });
    }

    playerCastle.recoil = 8;
    playerCooldown = autoFire ? 0.36 : 0.28;
    spawnParticles(pos.x + Math.cos(aimAngle) * 18, pos.y + Math.sin(aimAngle) * 18, '#fde047', 8, 100, 3.5);
    window.soundFX.playLaunch(false);
    window.soundFX.playPigOink(false);

    if (turnBasedMode) {
      turnPhase = 'flying';
      volleySplit = false;
      volleyHitCastle = false;
      setTurnHint(`🚀 ${count} 隻藍豬出擊！`);
    } else if (!hasFiredOnce) {
      hasFiredOnce = true;
      aimHint.classList.add('fade');
    }
  }

  function fireEnemyRocket() {
    if (gameState !== 'playing') return;
    if (projectiles.length >= MAX_PROJECTILES) return;

    const count = Math.max(1, enemyCastle.pigsLeft);
    const pos = getCannonWorldPos(enemyCastle);

    // Fair duel right from Level 1: enemy actively aims through x5 / x20 gates toward player!
    let baseVx, baseVy;
    const eligibleGates = gates.filter((g) => g.multiplier <= 20);
    if (eligibleGates.length > 0 && Math.random() < 0.65) {
      const chosenGate = eligibleGates[Math.floor(Math.random() * eligibleGates.length)];
      const tHalf = 0.92 + Math.random() * 0.1;
      baseVx = (chosenGate.x - pos.x) / tHalf;
      baseVy = (chosenGate.y - pos.y - 0.5 * GRAVITY * tHalf * tHalf) / tHalf;
    } else {
      const targetX = playerCastle.x + (Math.random() - 0.5) * 75;
      const targetY = playerCastle.y - 35;
      const flightTime = 1.65 + Math.random() * 0.25;
      baseVx = (targetX - pos.x) / flightTime;
      baseVy = (targetY - pos.y - 0.5 * GRAVITY * flightTime * flightTime) / flightTime;
    }

    const baseAngle = Math.atan2(baseVy, baseVx);
    const baseSpeed = Math.hypot(baseVx, baseVy);

    for (let k = 0; k < count; k++) {
      if (projectiles.length >= MAX_PROJECTILES) break;
      const spread = count > 1 ? ((k / (count - 1)) - 0.5) * 0.09 : 0;
      const spdFactor = count > 1 ? 0.95 + (k / (count - 1)) * 0.1 : 1;
      const a = baseAngle + spread;
      const spd = baseSpeed * spdFactor;

      projectiles.push({
        x: pos.x - 16 + k * 2,
        y: pos.y - 6,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        fromPlayer: false,
        damage: 2.2 + Math.min(2.8, level * 0.35),
        radius: 5.8,
        passedGates: new Set(),
        smokeTimer: k * 0.02
      });
    }

    enemyCastle.recoil = 8;
    window.soundFX.playLaunch(true);
    window.soundFX.playPigOink(true);

    if (turnBasedMode) {
      turnPhase = 'flying';
      volleySplit = false;
      volleyHitCastle = false;
      setTurnHint(`🐗 ${count} 隻紅豬反擊！`);
    }
  }

  // Handle multiplier gate split (works fairly for BOTH sides!)
  function splitProjectile(proj, gate) {
    gate.flash = 1.0;
    volleySplit = true;
    if (turnBasedMode) {
      setTurnHint(`🔥 穿過 x${gate.multiplier} 閘門！大量小豬傾瀉！`);
    }
    window.soundFX.playMultiply();
    spawnFloatingText(gate.x, gate.y - gate.h / 2 - 10, `x${gate.multiplier}!`, '#fde047');
    spawnParticles(proj.x, proj.y, '#facc15', 10, 120, 3.5);

    const availableSlots = Math.max(0, MAX_PROJECTILES - projectiles.length);
    const desiredExtra = gate.multiplier - 1;
    // Scale visual split cap smoothly when a multi-pig volley hits a gate
    const perShotCap = projectiles.length > 25 ? 5 : (projectiles.length > 8 ? 10 : SPLIT_VISUAL_CAP);
    const actualExtra = Math.min(desiredExtra, perShotCap - 1, availableSlots);

    const totalSpawned = 1 + actualExtra;
    const capMult = proj.fromPlayer ? Math.min(gate.multiplier, 10) : Math.min(gate.multiplier, 3.2);
    const damageScale = capMult / totalSpawned;
    proj.damage = Math.max(proj.fromPlayer ? 2.2 : 0.9, proj.damage * damageScale);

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

  // Check projectile vs castle bricks
  function checkCastleCollision(proj, castle) {
    // Transform projectile into castle local space
    const dx = proj.x - castle.x;
    const dy = proj.y - castle.y;
    const cos = Math.cos(-castle.angle);
    const sin = Math.sin(-castle.angle);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    for (let i = castle.bricks.length - 1; i >= 0; i--) {
      const b = castle.bricks[i];
      if (
        lx + proj.radius >= b.lx - b.w / 2 &&
        lx - proj.radius <= b.lx + b.w / 2 &&
        ly + proj.radius >= b.ly - b.h / 2 &&
        ly - proj.radius <= b.ly + b.h / 2
      ) {
        // Apply damage to hit brick
        b.hp -= proj.damage;
        b.hitFlash = 1;
        volleyHitCastle = true;
        castle.scaredTimer = Math.max(castle.scaredTimer, 1.0);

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
      gameState = 'rescuing';
      rescuePhase = 'driving';
      rescueTimer = 0;
      princessRescued = false;
      projectiles = [];
      playerCastle.scaredTimer = 0;
      playerCastle.laughTimer = 0;
      enemyCastle.scaredTimer = 0;
      enemyCastle.laughTimer = 0;
      setTurnHint('🚜 擊敗紅豬！駕駛藍色坦克過山救公主！');
    } else if (playerBricksLeft === 0 || playerCoresLeft === 0) {
      gameState = 'lost';
      window.soundFX.playDefeat();
      showModal(false);
    }
  }

  function showModal(won) {
    modalOverlay.classList.remove('hidden');
    if (won) {
      modalIcon.textContent = '👸🐷💖';
      modalTitle.textContent = `第 ${level} 關：成功救出公主！`;
      modalDesc.textContent = '紅色坦克小豬已被擊敗，被困嘅公主小豬重獲自由啦！';
      modalPrimaryBtn.textContent = '下一關';
      modalPrimaryBtn.onclick = () => startLevel(level + 1);
    } else {
      modalIcon.textContent = '🐷💥';
      modalTitle.textContent = '藍豬堡壘淪陷';
      modalDesc.textContent = '仲未救到公主！調好拋物線再次挑戰紅色坦克小豬！';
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
    // Smooth relative drag: touch anywhere, slide UP/DOWN for height, LEFT/RIGHT for distance
    const dx = dragCurrent.x - dragStart.x;
    const dy = dragCurrent.y - dragStart.y;

    const minAngle = -Math.PI * 0.44; // high arc (~ -79 deg)
    const maxAngle = -Math.PI * 0.07; // low arc (~ -12.6 deg)
    // Sliding UP (dy < 0) makes angle more negative (higher arc)
    aimAngle = Math.max(minAngle, Math.min(maxAngle, dragStartAngle + dy * 0.0042));

    const minPower = 340;
    const maxPower = 960;
    // Sliding RIGHT (dx > 0) increases power (farther)
    aimPower = Math.max(minPower, Math.min(maxPower, dragStartPower + dx * 1.55));
  }

  function onPointerDown(e) {
    if (gameState !== 'playing') return;
    if (turnBasedMode && (turn !== 'player' || turnPhase !== 'aiming')) return;
    window.soundFX.init();
    isDragging = true;
    const pos = getCanvasPos(e.clientX, e.clientY);
    dragStart = pos;
    dragCurrent = pos;
    dragStartAngle = aimAngle;
    dragStartPower = aimPower;
  }

  function onPointerMove(e) {
    if (!isDragging) return;
    dragCurrent = getCanvasPos(e.clientX, e.clientY);
    updateAimFromDrag();
  }

  function onPointerUp() {
    if (!isDragging) return;
    isDragging = false;
    if (!autoFire || turnBasedMode) {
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
    turnBasedMode = !turnBasedMode;
    autoFire = !turnBasedMode;
    autofireBtn.textContent = turnBasedMode ? '🎬 回合追蹤' : '⚡ 連射對轟';
    autofireBtn.classList.toggle('active', !turnBasedMode);

    if (turnBasedMode) {
      turn = 'player';
      turnPhase = projectiles.length > 0 ? 'flying' : 'aiming';
      setTurnHint('🔵 藍豬回合：上下調高低、左右調遠近，放手發射！');
    } else {
      camera.targetX = W / 2;
      camera.targetY = H / 2;
      camera.targetZoom = 1;
      setTurnHint('⚡ 連射模式：按住畫面即可自動連射！');
    }
  });

  muteBtn.addEventListener('click', () => {
    const muted = window.soundFX.toggleMute();
    muteBtn.textContent = muted ? '🔇' : '🔊';
  });

  if (fullscreenBtn) {
    fullscreenBtn.addEventListener('click', async () => {
      const el = document.documentElement;
      try {
        if (!document.fullscreenElement) {
          if (el.requestFullscreen) {
            await el.requestFullscreen({ navigationUI: 'hide' });
          } else if (el.webkitRequestFullscreen) {
            el.webkitRequestFullscreen();
          }
          if (screen.orientation && screen.orientation.lock) {
            screen.orientation.lock('landscape').catch(() => {});
          }
          fullscreenBtn.textContent = '退出全屏';
        } else {
          if (document.exitFullscreen) await document.exitFullscreen();
          fullscreenBtn.textContent = '⛶ 全屏';
        }
      } catch (_) {}
    });
  }

  restartBtn.addEventListener('click', () => {
    startLevel(level);
  });

  // On-screen D-Pad & Fire Button + Keyboard Arrow Keys
  const bindDpadBtn = (id, dir) => {
    const el = document.getElementById(id);
    if (!el) return;
    const startHold = (e) => {
      e.preventDefault();
      window.soundFX.init();
      dpadState[dir] = true;
      el.classList.add('pressed');
    };
    const endHold = () => {
      dpadState[dir] = false;
      el.classList.remove('pressed');
    };
    el.addEventListener('pointerdown', startHold);
    el.addEventListener('pointerup', endHold);
    el.addEventListener('pointercancel', endHold);
    el.addEventListener('pointerleave', endHold);
  };
  bindDpadBtn('btn-up', 'up');
  bindDpadBtn('btn-down', 'down');
  bindDpadBtn('btn-left', 'left');
  bindDpadBtn('btn-right', 'right');
  bindDpadBtn('btn-tank-back', 'tankBack');
  bindDpadBtn('btn-tank-fwd', 'tankFwd');

  const fireBtn = document.getElementById('fire-btn');
  if (fireBtn) {
    fireBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      window.soundFX.init();
      firePlayerRocket();
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); dpadState.up = true; }
    else if (e.key === 'ArrowDown') { e.preventDefault(); dpadState.down = true; }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); dpadState.left = true; }
    else if (e.key === 'ArrowRight') { e.preventDefault(); dpadState.right = true; }
    else if (e.key === 'a' || e.key === 'A') { dpadState.tankBack = true; }
    else if (e.key === 'd' || e.key === 'D') { dpadState.tankFwd = true; }
    else if (e.key === ' ' || e.key === 'Enter') {
      if (gameState === 'playing') {
        e.preventDefault();
        window.soundFX.init();
        firePlayerRocket();
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowUp') dpadState.up = false;
    else if (e.key === 'ArrowDown') dpadState.down = false;
    else if (e.key === 'ArrowLeft') dpadState.left = false;
    else if (e.key === 'ArrowRight') dpadState.right = false;
    else if (e.key === 'a' || e.key === 'A') dpadState.tankBack = false;
    else if (e.key === 'd' || e.key === 'D') dpadState.tankFwd = false;
  });

  if (avatarBtn && avatarModal) {
    avatarBtn.addEventListener('click', () => {
      avatarModal.classList.remove('hidden');
    });
    avatarCloseBtn.addEventListener('click', () => {
      avatarModal.classList.add('hidden');
    });
    avatarResetBtn.addEventListener('click', () => {
      customAvatars.player = null;
      customAvatars.enemy = null;
      invalidatePigSprites();
      try {
        localStorage.removeItem('angryPig_playerAvatar');
        localStorage.removeItem('angryPig_enemyAvatar');
      } catch (_) {}
      avatarModal.classList.add('hidden');
    });
    playerAvatarInput.addEventListener('change', (e) => {
      handleAvatarFile(e.target.files[0], 'angryPig_playerAvatar', 'player');
    });
    enemyAvatarInput.addEventListener('change', (e) => {
      handleAvatarFile(e.target.files[0], 'angryPig_enemyAvatar', 'enemy');
    });
  }

  // Update loop
  function update(dt) {
    elapsed += dt;

    // Clouds
    for (const c of clouds) {
      c.x += c.speed * dt;
      if (c.x > W + 80) c.x = -80;
    }

    // Flying Dragon patrol & timers (Level 2+ while alive)
    for (let i = dragonFireBeams.length - 1; i >= 0; i--) {
      dragonFireBeams[i].life -= dt;
      if (dragonFireBeams[i].life <= 0) dragonFireBeams.splice(i, 1);
    }
    if (dragonCamTimer > 0) dragonCamTimer = Math.max(0, dragonCamTimer - dt);

    if (dragon.alive) {
      const dragonBaseY = Math.max(34, getLightningCeilingY() - 6);
      dragon.x += dragon.vx * dt;
      if (dragon.x > W * 0.82) {
        dragon.x = W * 0.82;
        dragon.vx = -Math.abs(dragon.vx);
      } else if (dragon.x < W * 0.18) {
        dragon.x = W * 0.18;
        dragon.vx = Math.abs(dragon.vx);
      }
      dragon.y = dragonBaseY + Math.sin(elapsed * 4) * 5;
      if (dragon.hitFlash > 0) dragon.hitFlash = Math.max(0, dragon.hitFlash - dt * 6);
      if (dragon.attackTimer > 0) {
        dragon.attackTimer = Math.max(0, dragon.attackTimer - dt);
      } else {
        dragon.facing = dragon.vx >= 0 ? 1 : -1;
      }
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
    if (playerCastle.laughTimer > 0) playerCastle.laughTimer = Math.max(0, playerCastle.laughTimer - dt);
    if (enemyCastle.laughTimer > 0) enemyCastle.laughTimer = Math.max(0, enemyCastle.laughTimer - dt);

    // Brick hit flash decay
    for (const b of playerCastle.bricks) {
      if (b.hitFlash > 0) b.hitFlash = Math.max(0, b.hitFlash - dt * 6);
    }
    for (const b of enemyCastle.bricks) {
      if (b.hitFlash > 0) b.hitFlash = Math.max(0, b.hitFlash - dt * 6);
    }

    // D-Pad / Keyboard: ▲▼◀▶ adjusts aim (height & distance), ⏪退 / 進⏩ (or A/D) drives Blue Tank!
    if (gameState === 'playing' && (!turnBasedMode || (turn === 'player' && turnPhase === 'aiming'))) {
      const minAngle = -Math.PI * 0.44;
      const maxAngle = -Math.PI * 0.07;
      if (dpadState.up) aimAngle = Math.max(minAngle, aimAngle - 0.85 * dt);
      if (dpadState.down) aimAngle = Math.min(maxAngle, aimAngle + 0.85 * dt);
      if (dpadState.left) aimPower = Math.max(340, aimPower - 320 * dt);
      if (dpadState.right) aimPower = Math.min(960, aimPower + 320 * dt);

      const moveDir = (dpadState.tankFwd ? 1 : 0) - (dpadState.tankBack ? 1 : 0);
      if (moveDir !== 0) {
        const minTankX = 64;
        const maxTankX = W / 2 - 65;
        playerCastle.x = Math.max(minTankX, Math.min(maxTankX, playerCastle.x + moveDir * 175 * dt));
        playerCastle.y = getTerrainY(playerCastle.x);
        playerCastle.angle = getTerrainSlopeAngle(playerCastle.x) * 0.6;
        if (Math.random() < 0.25) {
          spawnParticles(playerCastle.x - moveDir * 22, playerCastle.y - 4, '#a3e635', 1, 55, 2.6);
        }
      }
    }

    // Auto-fire when holding screen (arcade mode only)
    if (gameState === 'playing' && !turnBasedMode && autoFire && isDragging) {
      autoFireTimer -= dt;
      if (autoFireTimer <= 0) {
        firePlayerRocket();
        autoFireTimer = 0.34;
      }
    }

    // Enemy AI firing (arcade vs turn-based cinematic)
    if (gameState === 'playing') {
      if (turnBasedMode) {
        if (turn === 'enemy' && turnPhase === 'aiming') {
          enemyThinkTimer -= dt;
          if (enemyThinkTimer <= 0) {
            fireEnemyRocket();
          }
        }
      } else {
        enemyFireTimer -= dt;
        if (enemyFireTimer <= 0) {
          fireEnemyRocket();
          enemyFireTimer = Math.max(1.5, 3.2 - level * 0.14) + Math.random() * 0.8;
        }
      }
    }

    // Gates animation
    for (const g of gates) {
      g.y = g.baseY + Math.sin(elapsed * g.moveSpeed + g.phase) * g.moveAmpY;
      if (g.flash > 0) g.flash = Math.max(0, g.flash - dt * 4);
    }

    // Projectiles update (gentler cinematic pace in turn-based mode so you can watch the angry pig fly!)
    const projDt = (turnBasedMode && turnPhase === 'flying') ? dt * 0.72 : dt;
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      if (!p) continue;
      p.vy += GRAVITY * projDt;
      p.x += p.vx * projDt;
      p.y += p.vy * projDt;

      // Smoke trail (throttled when many projectiles are flying)
      p.smokeTimer -= dt;
      if (p.smokeTimer <= 0) {
        p.smokeTimer = projectiles.length > 25 ? 0.12 : 0.04;
        if (particles.length < 180) {
          particles.push({
            x: p.x,
            y: p.y,
            vx: (Math.random() - 0.5) * 18,
            vy: (Math.random() - 0.5) * 18 - 10,
            life: 0.25,
            maxLife: 0.25,
            color: p.fromPlayer ? 'rgba(226,232,240,0.6)' : 'rgba(254,202,202,0.6)',
            size: p.radius * 0.7,
            gravity: -20
          });
        }
      }

      // Level 2+ Flying Dragon: player piggies can shoot the Dragon, OR if flying above the boundary the Dragon shoots them down!
      if (dragon.alive) {
        // 1. Check if player piggy directly hits the Flying Dragon
        if (p.fromPlayer && Math.hypot(p.x - dragon.x, p.y - dragon.y) < 34) {
          dragon.hp -= p.damage * 1.4;
          dragon.hitFlash = 1;
          spawnParticles(p.x, p.y, '#f97316', 8, 130, 3.5);
          window.soundFX.playExplosion(false);
          triggerShake(2.2, 0.08);
          if (dragon.hp <= 0) {
            dragon.alive = false;
            dragonCamTimer = 0.85;
            window.soundFX.playExplosion(true);
            spawnParticles(dragon.x, dragon.y, '#facc15', 20, 180, 4.5);
            spawnParticles(dragon.x, dragon.y, '#ef4444', 16, 160, 4);
            spawnFloatingText(dragon.x, dragon.y, '🐉 擊落飛龍！領空解封！', '#fde047');
            setTurnHint('🎉 成功擊落飛龍！依家可以安心射 x50！');
          }
          projectiles.splice(i, 1);
          continue;
        }

        // 2. Check high-altitude Dragon airspace boundary -> Dragon fires flame missile & camera zooms in!
        const dangerY = getLightningCeilingY();
        if (p.y < dangerY) {
          dragon.facing = p.x >= dragon.x ? 1 : -1;
          dragon.attackTimer = 0.45;
          dragonCamTimer = 0.85;
          const mouthX = dragon.x + dragon.facing * 26;
          const mouthY = dragon.y + 2;
          dragonFireBeams.push({ x1: mouthX, y1: mouthY, x2: p.x, y2: p.y, life: 0.34, maxLife: 0.34 });
          window.soundFX.playExplosion(true);
          spawnParticles(p.x, p.y, '#f97316', 10, 150, 4);
          spawnParticles(p.x, p.y, '#fde047', 6, 120, 3);
          spawnFloatingText(p.x, p.y + 18, '🐉 飛龍飛彈擊落!', '#fb923c');
          setTurnHint('🐉 飛龍發射飛彈擊落高空小豬！');
          triggerShake(3.2, 0.12);
          projectiles.splice(i, 1);
          continue;
        }
      }

      // Check multiplier gates (fair duel: BOTH player and enemy bullets split!)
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

      // Trigger scared expression + panicked piggy squeal when opposing projectile approaches
      const targetCastle = p.fromPlayer ? enemyCastle : playerCastle;
      const distToCastle = Math.hypot(p.x - targetCastle.x, p.y - (targetCastle.y - 50));
      const approaching = p.fromPlayer ? p.vx > 0 : p.vx < 0;
      if (approaching && distToCastle < 260) {
        if (targetCastle.scaredTimer <= 0.05) {
          window.soundFX.playPigSqueal();
        }
        targetCastle.scaredTimer = 0.45;
      }

      // Check castle collision
      if (checkCastleCollision(p, targetCastle)) {
        if (gameState !== 'playing') {
          // checkWinLose() cleared projectiles & entered rescuing/lost state — exit loop safely!
          break;
        }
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
        // Carve through the mountain (costs this bullet, opens a tunnel for others!)
        carveTerrain(p.x, 26, 30);
        spawnParticles(p.x, groundY, '#78350f', 7, 110, 3.8);
        spawnParticles(p.x, groundY, '#fb923c', 5, 95, 3.2);
        spawnParticles(p.x, groundY, '#84cc16', 4, 80, 2.8);
        window.soundFX.playExplosion(false);
        triggerShake(2.2, 0.08);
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

    // Rescue sequence: drive Blue Tank over, then Blue Piggy walks over to rescue the Princess!
    if (gameState === 'rescuing') {
      const tankStopX = enemyCastle.x - 42;
      const princessDoorX = enemyCastle.x + enemyCastle.width / 2 + 6;
      if (rescuePhase === 'driving') {
        playerCastle.x = Math.min(tankStopX, playerCastle.x + 245 * dt);
        playerCastle.y = getTerrainY(playerCastle.x);
        playerCastle.angle = getTerrainSlopeAngle(playerCastle.x) * 0.65;

        if (Math.random() < 0.45) {
          spawnParticles(playerCastle.x - 20, playerCastle.y - 4, '#a3e635', 2, 70, 3);
        }

        if (playerCastle.x >= tankStopX) {
          rescuePhase = 'walking';
          heroPigActive = true;
          heroPigX = playerCastle.x + 12;
          heroPigY = getTerrainY(heroPigX) - 18;
          heroStepTimer = 0;
          heroStepCount = 0;
          window.soundFX.playPigRunStep(0);
          setTurnHint('🐷 藍豬落車跑過去救公主！');
        }
      } else if (rescuePhase === 'walking') {
        heroPigX = Math.min(princessDoorX, heroPigX + 115 * dt);
        heroPigY = getTerrainY(heroPigX) - 18 - Math.abs(Math.sin(elapsed * 14)) * 7;

        heroStepTimer += dt;
        if (heroStepTimer >= 0.16) {
          heroStepTimer = 0;
          heroStepCount += 1;
          window.soundFX.playPigRunStep(heroStepCount);
        }

        if (heroPigX >= princessDoorX) {
          rescuePhase = 'freed';
          rescueTimer = 1.55;
          princessRescued = true;
          window.soundFX.playPigCheer();
          window.soundFX.playVictory();
          const cageWorld = castleLocalToWorld(enemyCastle, enemyCastle.width / 2 + 26, -34);
          spawnParticles(cageWorld.x, cageWorld.y, '#facc15', 18, 170, 4.5);
          spawnParticles(cageWorld.x, cageWorld.y, '#f472b6', 14, 150, 4);
          spawnFloatingText(cageWorld.x - 15, cageWorld.y - 35, '救出公主啦！💖', '#fde047');
          setTurnHint('👸 成功救出公主小豬！💖');
        }
      } else if (rescuePhase === 'freed') {
        heroPigY = getTerrainY(heroPigX) - 18 - Math.abs(Math.sin(elapsed * 10)) * 5;
        rescueTimer -= dt;
        if (rescueTimer <= 0) {
          gameState = 'won';
          showModal(true);
        }
      }
    }

    // Turn-based cinematic camera & turn transitions
    updateCameraAndTurn(dt);
  }

  function updateCameraAndTurn(dt) {
    if (!turnBasedMode) {
      camera.targetX = W / 2;
      camera.targetY = H / 2;
      camera.targetZoom = 1;
    } else if (gameState === 'playing') {
      const targetCastle = turn === 'player' ? enemyCastle : playerCastle;

      if (dragonCamTimer > 0) {
        // Dramatic close-up when Flying Dragon fires missile at high-flying piggies!
        camera.targetX = dragon.x;
        camera.targetY = Math.max(95, dragon.y + 32);
        camera.targetZoom = 1.9;
      } else if (turnPhase === 'aiming') {
        camera.targetX = W / 2;
        camera.targetY = H / 2;
        camera.targetZoom = 1;
      } else if (turnPhase === 'flying') {
        if (projectiles.length > 0) {
          // Compute average position and closest distance to target castle
          let sumX = 0;
          let sumY = 0;
          let minDist = Infinity;
          for (const p of projectiles) {
            sumX += p.x;
            sumY += p.y;
            const d = Math.hypot(p.x - targetCastle.x, p.y - (targetCastle.y - 55));
            if (d < minDist) minDist = d;
          }
          const avgX = sumX / projectiles.length;
          const avgY = sumY / projectiles.length;

          if (minDist < 185 || volleyHitCastle) {
            // Dramatic close-up on defending pigs' shocked faces!
            targetCastle.scaredTimer = Math.max(targetCastle.scaredTimer, 0.9);
            camera.targetX = targetCastle.x;
            camera.targetY = targetCastle.y - 65;
            camera.targetZoom = 2.0;
            setTurnHint(
              turn === 'player'
                ? '😱 紅豬嚇到面青！'
                : '😱 藍豬嚇到面青！'
            );
          } else if (volleySplit) {
            // Frame the swarm of multiplied angry pigs rushing toward the castle
            camera.targetX = avgX * 0.65 + targetCastle.x * 0.35;
            camera.targetY = Math.min(H - 140, Math.max(130, avgY));
            camera.targetZoom = 1.32;
          } else {
            // Follow the single furious pig closely so its angry face is clearly visible
            const lead = projectiles[0];
            camera.targetX = lead.x;
            camera.targetY = Math.min(H - 150, Math.max(120, lead.y));
            camera.targetZoom = 1.68;
          }
        } else {
          // All projectiles from this shot have landed
          turnPhase = 'reaction';
          if (volleyHitCastle) {
            reactionTimer = 1.15;
            targetCastle.scaredTimer = Math.max(targetCastle.scaredTimer, 1.15);
            camera.targetX = targetCastle.x;
            camera.targetY = targetCastle.y - 65;
            camera.targetZoom = 2.05;
          } else {
            // Missed completely! Defending pigs mock and laugh loudly!
            reactionTimer = 1.55;
            targetCastle.scaredTimer = 0;
            targetCastle.laughTimer = 1.65;
            window.soundFX.playLaugh();
            spawnFloatingText(targetCastle.x, targetCastle.y - 115, '哈哈哈！射唔中🤣', '#fde047');
            camera.targetX = targetCastle.x;
            camera.targetY = targetCastle.y - 65;
            camera.targetZoom = 2.05;
            setTurnHint(
              turn === 'player'
                ? '🤣 紅豬：哈哈哈！射唔中！'
                : '🤣 藍豬：哈哈哈！射唔中！'
            );
          }
        }
      } else if (turnPhase === 'reaction') {
        reactionTimer -= dt;
        if (reactionTimer <= 0) {
          // Switch turn and smoothly zoom back out to full battlefield
          turn = turn === 'player' ? 'enemy' : 'player';
          turnPhase = 'aiming';
          volleySplit = false;
          volleyHitCastle = false;
          if (turn === 'enemy') {
            enemyThinkTimer = 0.55;
            setTurnHint('🔴 紅豬反擊回合！準備開炮...');
          } else {
            setTurnHint('🔵 藍豬回合：用方向掣或拖曳瞄準，按發射！');
          }
        }
      }
    } else if (gameState === 'rescuing') {
      if (rescuePhase === 'driving') {
        camera.targetX = playerCastle.x + 35;
        camera.targetY = Math.min(H - 130, playerCastle.y - 50);
        camera.targetZoom = 1.5;
      } else if (rescuePhase === 'walking') {
        camera.targetX = heroPigX + 20;
        camera.targetY = Math.min(H - 120, heroPigY - 25);
        camera.targetZoom = 1.85;
      } else {
        camera.targetX = enemyCastle.x + 24;
        camera.targetY = Math.min(H - 120, enemyCastle.y - 50);
        camera.targetZoom = 1.95;
      }
    } else {
      // Game won or lost: zoom out to show outcome
      camera.targetX = W / 2;
      camera.targetY = H / 2;
      camera.targetZoom = 1;
    }

    // Clamp target center so zoomed viewport stays cleanly framed
    const halfViewW = W / (2 * camera.targetZoom);
    const halfViewH = H / (2 * camera.targetZoom);
    if (halfViewW < W / 2) {
      camera.targetX = Math.max(halfViewW, Math.min(W - halfViewW, camera.targetX));
    } else {
      camera.targetX = W / 2;
    }
    if (halfViewH < H / 2) {
      camera.targetY = Math.max(halfViewH, Math.min(H - halfViewH, camera.targetY));
    } else {
      camera.targetY = H / 2;
    }

    // Gentle, natural camera easing
    const speed = (turnPhase === 'reaction' || volleyHitCastle) ? 4.2 : 3.4;
    const lerp = 1 - Math.exp(-speed * dt);
    camera.x += (camera.targetX - camera.x) * lerp;
    camera.y += (camera.targetY - camera.y) * lerp;
    camera.zoom += (camera.targetZoom - camera.zoom) * lerp;
  }

  // Pre-render static black night sky, stars, moon, hills & castle interior once (0 gradients per frame!)
  function buildBgCache() {
    const off = document.createElement('canvas');
    off.width = W;
    off.height = H;
    const bctx = off.getContext('2d');

    const sky = bctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#000000');
    sky.addColorStop(0.6, '#090d16');
    sky.addColorStop(1, '#111827');
    bctx.fillStyle = sky;
    bctx.fillRect(0, 0, W, H);

    // Night stars
    bctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    for (let i = 0; i < 32; i++) {
      const sx = ((i * 197 + 53) % 1000) / 1000 * W;
      const sy = ((i * 313 + 29) % 1000) / 1000 * (H * 0.65);
      bctx.beginPath();
      bctx.arc(sx, sy, (i % 3 === 0) ? 1.7 : 1.0, 0, Math.PI * 2);
      bctx.fill();
    }

    // Moon glow
    const moonGrad = bctx.createRadialGradient(W * 0.78, 120, 12, W * 0.78, 120, 90);
    moonGrad.addColorStop(0, 'rgba(248, 250, 252, 0.95)');
    moonGrad.addColorStop(0.3, 'rgba(226, 232, 240, 0.4)');
    moonGrad.addColorStop(1, 'rgba(226, 232, 240, 0)');
    bctx.fillStyle = moonGrad;
    bctx.beginPath();
    bctx.arc(W * 0.78, 120, 90, 0, Math.PI * 2);
    bctx.fill();

    bctx.fillStyle = '#f8fafc';
    bctx.beginPath();
    bctx.arc(W * 0.78, 120, 25, 0, Math.PI * 2);
    bctx.fill();

    // Distant dark silhouette hills
    bctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
    bctx.beginPath();
    bctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 28) {
      const y = (H - 150) - Math.sin(x * 0.01) * 35 - Math.cos(x * 0.022) * 18;
      bctx.lineTo(x, y);
    }
    bctx.lineTo(W, H);
    bctx.closePath();
    bctx.fill();

    // Castle interior stone pillars & banners
    const pillarPositions = [0.04, 0.27, 0.73, 0.96];
    for (const ratio of pillarPositions) {
      const px = W * ratio;
      const pw = Math.max(24, W * 0.032);
      const pGrad = bctx.createLinearGradient(px - pw / 2, 0, px + pw / 2, 0);
      pGrad.addColorStop(0, '#334155');
      pGrad.addColorStop(0.5, '#64748b');
      pGrad.addColorStop(1, '#334155');
      bctx.fillStyle = pGrad;
      bctx.fillRect(px - pw / 2, 0, pw, H);

      bctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
      bctx.lineWidth = 1.2;
      for (let y = 36; y < H; y += 38) {
        bctx.beginPath();
        bctx.moveTo(px - pw / 2, y);
        bctx.lineTo(px + pw / 2, y);
        bctx.stroke();
      }

      if (ratio === 0.27 || ratio === 0.73) {
        const ty = H * 0.36;
        bctx.fillStyle = '#78350f';
        bctx.fillRect(px - 3, ty, 6, 16);
        const torchGrad = bctx.createRadialGradient(px, ty - 4, 2, px, ty - 4, 26);
        torchGrad.addColorStop(0, 'rgba(254, 240, 138, 0.95)');
        torchGrad.addColorStop(0.45, 'rgba(251, 146, 60, 0.5)');
        torchGrad.addColorStop(1, 'rgba(251, 146, 60, 0)');
        bctx.fillStyle = torchGrad;
        bctx.beginPath();
        bctx.arc(px, ty - 4, 26, 0, Math.PI * 2);
        bctx.fill();
      }
    }

    // Castle ceiling & banners
    bctx.fillStyle = 'rgba(30, 41, 59, 0.55)';
    bctx.fillRect(0, 0, W, 38);

    const bannerPositions = [0.155, 0.845];
    for (const br of bannerPositions) {
      const bx = W * br;
      bctx.fillStyle = '#db2777';
      bctx.beginPath();
      bctx.moveTo(bx - 16, 36);
      bctx.lineTo(bx + 16, 36);
      bctx.lineTo(bx + 16, 98);
      bctx.lineTo(bx, 114);
      bctx.lineTo(bx - 16, 98);
      bctx.closePath();
      bctx.fill();
      bctx.strokeStyle = '#facc15';
      bctx.lineWidth = 2;
      bctx.stroke();
      bctx.fillStyle = '#fde047';
      bctx.font = '14px sans-serif';
      bctx.textAlign = 'center';
      bctx.fillText('👑', bx, 74);
    }

    bgCache = off;
  }

  // Drawing helpers (ultra-fast cached background + live lightning & clouds)
  function drawBackground() {
    if (!bgCache) buildBgCache();
    ctx.drawImage(bgCache, 0, 0);

    // Ultra-lightweight 1-pass lightning bolts (only when striking high bullets — no full-screen flash)
    if (lightningBolts.length > 0) {
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (const bolt of lightningBolts) {
        for (const s of bolt.segments) {
          ctx.moveTo(s.x1, s.y1);
          ctx.lineTo(s.x2, s.y2);
        }
      }
      ctx.stroke();
    }

    // Night clouds
    ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
    for (const c of clouds) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 20 * c.scale, 0, Math.PI * 2);
      ctx.arc(c.x + 18 * c.scale, c.y - 5 * c.scale, 24 * c.scale, 0, Math.PI * 2);
      ctx.arc(c.x + 38 * c.scale, c.y, 18 * c.scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawTerrain() {
    // Fast solid earth fill + grass top (step 16px = 2x fewer vertices, zero gradient allocation)
    ctx.fillStyle = '#5c2808';
    ctx.beginPath();
    ctx.moveTo(-400, H + 300);
    for (let x = -400; x <= W + 400; x += 16) {
      ctx.lineTo(x, getTerrainY(x));
    }
    ctx.lineTo(W + 400, H + 300);
    ctx.closePath();
    ctx.fill();

    // Thick green grass top
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let x = -400; x <= W + 400; x += 16) {
      const y = getTerrainY(x) + 4;
      if (x === -400) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let x = -400; x <= W + 400; x += 16) {
      const y = getTerrainY(x) + 11;
      if (x === -400) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawCastle(castle) {
    ctx.save();
    ctx.translate(castle.x, castle.y);
    ctx.rotate(castle.angle);

    // Tank tread belt for both Blue Tank & Red Tank
    const span = castle.width - 20;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(-span / 2 - 14, -17, span + 28, 22, 11);
    ctx.fill();
    ctx.strokeStyle = castle.isPlayer ? '#38bdf8' : '#64748b';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Wheels
    const wheelCount = 3;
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

    // Sloped armored tank hull chassis
    ctx.fillStyle = castle.isPlayer ? '#1d4ed8' : '#991b1b';
    ctx.beginPath();
    ctx.moveTo(-castle.width / 2 - 6, -18);
    ctx.lineTo(castle.width / 2 + 6, -18);
    ctx.lineTo(castle.width / 2 + (castle.isPlayer ? 12 : 2), -26);
    ctx.lineTo(-castle.width / 2 - (castle.isPlayer ? 2 : 12), -26);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.stroke();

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

    // Heavy tank gun barrel
    const recoilX = -castle.recoil;
    const barrelLen = castle.isPlayer ? 32 : 26;
    ctx.fillStyle = '#334155';
    ctx.fillRect(recoilX, -6, barrelLen, 12);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(recoilX, -6, barrelLen, 12);

    // Muzzle brake
    ctx.fillStyle = castle.isPlayer ? '#38bdf8' : '#f87171';
    ctx.fillRect(recoilX + barrelLen - 5, -7.5, 7, 15);
    ctx.strokeRect(recoilX + barrelLen - 5, -7.5, 7, 15);
    ctx.restore();

    // Armored tank turret dome
    ctx.fillStyle = castle.isPlayer ? '#1e40af' : '#7f1d1d';
    ctx.beginPath();
    ctx.arc(cx, cy, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Guardian Pigs defending their castle!
    const isScared = castle.scaredTimer > 0;
    const isLaughing = !isScared && castle.laughTimer > 0;
    const facing = castle.isPlayer ? 1 : -1;
    const bandColor = castle.isPlayer ? '#2563eb' : '#dc2626';
    const avatarImg = castle.isPlayer ? customAvatars.player : customAvatars.enemy;

    // Draw remaining crew pigs on the tank deck using cached sprites (zero gradients per frame!)
    const mood = isScared ? 'scared' : (isLaughing ? 'laugh' : 'normal');
    const crewCount = Math.max(0, castle.pigsLeft - 1);
    for (let c = 0; c < crewCount; c++) {
      const row = Math.floor(c / 5);
      const col = c % 5;
      const cxOff = (col - 2) * 14;
      const cyOff = -30 - row * 13;
      drawCachedPig(ctx, cxOff, cyOff, 8.2, castle.isPlayer, facing, mood);
    }

    // 1. Commander Pig perched behind the cannon (hops off when walking to rescue Princess!)
    if (!(castle.isPlayer && heroPigActive) && castle.pigsLeft > 0) {
      const pigX = castle.isPlayer ? -10 : 10;
      const pigY = castle.cannonOffset.y - 14 - castle.recoil * 0.45;
      drawCachedPig(ctx, pigX, pigY, 17, castle.isPlayer, facing, mood);
    }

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
      scared: isScared,
      laughing: isLaughing,
      avatarImg
    });
    drawGuardShield(guard1X + facing * 10, guard1Y + 2);

    const guard2X = castle.isPlayer ? -castle.width / 2 + 10 : castle.width / 2 - 10;
    const guard2Y = castle.cannonOffset.y + 4;
    drawAngryPig(ctx, guard2X, guard2Y, 12, {
      facing,
      bandColor,
      showBand: true,
      scared: isScared,
      laughing: isLaughing,
      avatarImg
    });

    // 3. Trapped Princess Pig in a cage on the Red Tank Pig!
    if (!castle.isPlayer) {
      drawTrappedPrincess(ctx, castle.width / 2 + 26, -34, princessRescued);
    }

    ctx.restore();
  }

  // Draw the Princess's Royal Tower Castle with the Princess Pig inside (or rescued!)
  function drawTrappedPrincess(c, x, y, rescued) {
    c.save();
    c.translate(x, y + 14);

    // Royal Princess Castle Tower behind/around her
    c.fillStyle = '#fbcfe8';
    c.strokeStyle = '#9d174d';
    c.lineWidth = 2;
    c.beginPath();
    c.roundRect(-26, -42, 52, 66, 4);
    c.fill();
    c.stroke();

    // Stone brick accents on tower
    c.fillStyle = 'rgba(244, 114, 182, 0.35)';
    c.fillRect(-24, -12, 18, 8);
    c.fillRect(4, 2, 18, 8);

    // Pointed Royal Pink Roof + Gold Flag
    c.fillStyle = '#db2777';
    c.beginPath();
    c.moveTo(-31, -42);
    c.lineTo(0, -76);
    c.lineTo(31, -42);
    c.closePath();
    c.fill();
    c.stroke();

    // Flagpole & golden pennant
    c.strokeStyle = '#facc15';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(0, -76);
    c.lineTo(0, -92);
    c.stroke();
    c.fillStyle = '#fde047';
    c.beginPath();
    c.moveTo(0, -92);
    c.lineTo(15, -86);
    c.lineTo(0, -80);
    c.closePath();
    c.fill();

    // Arched balcony window where Princess stands
    c.fillStyle = '#4c0519';
    c.beginPath();
    c.arc(0, -20, 15, Math.PI, 0);
    c.lineTo(15, 6);
    c.lineTo(-15, 6);
    c.closePath();
    c.fill();

    const bounce = rescued ? -Math.abs(Math.sin(elapsed * 10)) * 7 : Math.sin(elapsed * 3) * 1.5;

    // Princess Pig body (cute, wearing golden crown)
    c.save();
    c.translate(0, -10 + bounce);

    // Cute ears
    c.fillStyle = '#fbcfe8';
    c.strokeStyle = '#9d174d';
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(-8.5, -9.5, 4.2, 0, Math.PI * 2);
    c.arc(8.5, -9.5, 4.2, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Head
    c.fillStyle = '#fce7f3';
    c.beginPath();
    c.arc(0, 0, 12, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Golden Crown
    c.fillStyle = '#facc15';
    c.strokeStyle = '#a16207';
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(-7, -10);
    c.lineTo(-9, -19);
    c.lineTo(-3, -14);
    c.lineTo(0, -21);
    c.lineTo(3, -14);
    c.lineTo(9, -19);
    c.lineTo(7, -10);
    c.closePath();
    c.fill();
    c.stroke();

    // Sparkling eyes (happy when rescued, worried/pleading when trapped)
    c.fillStyle = '#0f172a';
    if (rescued) {
      c.strokeStyle = '#831843';
      c.lineWidth = 1.8;
      c.beginPath();
      c.arc(-4.2, -2, 2.4, Math.PI, 0);
      c.moveTo(2, -2);
      c.arc(4.2, -2, 2.4, Math.PI, 0);
      c.stroke();
    } else {
      c.beginPath();
      c.arc(-4.2, -2, 2.2, 0, Math.PI * 2);
      c.arc(4.2, -2, 2.2, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(-4.9, -2.7, 0.85, 0, Math.PI * 2);
      c.arc(3.5, -2.7, 0.85, 0, Math.PI * 2);
      c.fill();
    }

    // Rosy cheeks
    c.fillStyle = 'rgba(244, 63, 94, 0.4)';
    c.beginPath();
    c.ellipse(-7, 2.5, 2.6, 1.7, 0, 0, Math.PI * 2);
    c.ellipse(7, 2.5, 2.6, 1.7, 0, 0, Math.PI * 2);
    c.fill();

    // Cute snout
    c.fillStyle = '#f472b6';
    c.beginPath();
    c.ellipse(0, 2.5, 4.2, 3, 0, 0, Math.PI * 2);
    c.fill();

    c.restore();

    if (!rescued) {
      // Iron prison bars across the Princess Castle window
      c.strokeStyle = '#94a3b8';
      c.lineWidth = 2;
      for (let bx = -10; bx <= 10; bx += 6.5) {
        c.beginPath();
        c.moveTo(bx, -32);
        c.lineTo(bx, 6);
        c.stroke();
      }

      // Golden lock at balcony base
      c.fillStyle = '#facc15';
      c.fillRect(-4, 2, 8, 7);

      // Tiny "救命呀!" speech bubble
      if (Math.sin(elapsed * 2.2) > 0.1) {
        c.fillStyle = 'rgba(255, 255, 255, 0.94)';
        c.beginPath();
        c.roundRect(-24, -106, 48, 17, 6);
        c.fill();
        c.fillStyle = '#be123c';
        c.font = 'bold 10px sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText('救命呀!', 0, -97.5);
      }
    } else {
      // Rescued heart!
      c.font = '18px sans-serif';
      c.textAlign = 'center';
      c.fillText('💖', 0, -44 + bounce);
    }

    c.restore();
  }

  // Draw a cute yet fierce (or panicked/scared, or laughing!) Angry Pig character
  function drawAngryPig(c, x, y, r, opts = {}) {
    const facing = opts.facing ?? 1;
    const bandColor = opts.bandColor || '#2563eb';
    const showBand = opts.showBand ?? true;
    const scared = opts.scared ?? false;
    const laughing = opts.laughing ?? false;
    const avatarImg = opts.avatarImg || null;

    c.save();
    // Slight nervous tremor when scared, or gleeful bounce when laughing
    const jitterX = scared ? (Math.random() - 0.5) * 2.2 : 0;
    const jitterY = scared
      ? (Math.random() - 0.5) * 2.2
      : laughing ? -Math.abs(Math.sin(elapsed * 18)) * 4.5 : 0;
    c.translate(x + jitterX, y + jitterY);
    if (laughing) c.rotate(Math.sin(elapsed * 14) * 0.12);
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

    // Chubby round head (or custom Q-version photo!)
    if (avatarImg && avatarImg.complete) {
      c.save();
      c.beginPath();
      c.arc(0, 0, r, 0, Math.PI * 2);
      c.clip();
      if (facing < 0) c.scale(-1, 1); // keep photo unmirrored for natural look
      c.drawImage(avatarImg, -r, -r, r * 2, r * 2);
      c.restore();

      c.strokeStyle = bandColor;
      c.lineWidth = Math.max(1.8, r * 0.14);
      c.beginPath();
      c.arc(0, 0, r, 0, Math.PI * 2);
      c.stroke();
    } else {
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
    }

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

    // If using custom photo, add Q-version headband, brows & scared/laughing overlay
    if (avatarImg && avatarImg.complete) {
      if (scared) {
        c.fillStyle = '#38bdf8';
        c.beginPath();
        c.moveTo(-r * 0.62, -r * 0.42);
        c.quadraticCurveTo(-r * 0.78, -r * 0.12, -r * 0.62, -r * 0.12);
        c.quadraticCurveTo(-r * 0.46, -r * 0.12, -r * 0.62, -r * 0.42);
        c.fill();
      } else if (laughing) {
        // Cheeky ^ ^ squinting eyes overlay
        c.strokeStyle = '#fde047';
        c.lineWidth = Math.max(2, r * 0.16);
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(-r * 0.45, -r * 0.1);
        c.lineTo(-r * 0.25, -r * 0.28);
        c.lineTo(-r * 0.05, -r * 0.1);
        c.moveTo(r * 0.12, -r * 0.1);
        c.lineTo(r * 0.32, -r * 0.28);
        c.lineTo(r * 0.52, -r * 0.1);
        c.stroke();
      } else {
        c.strokeStyle = '#4c0519';
        c.lineWidth = Math.max(2, r * 0.16);
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(-r * 0.48, -r * 0.36);
        c.lineTo(-r * 0.08, -r * 0.2);
        c.moveTo(r * 0.54, -r * 0.36);
        c.lineTo(r * 0.14, -r * 0.2);
        c.stroke();
      }
      c.restore();
      return;
    }

    // Rosy cute cheeks
    c.fillStyle = 'rgba(244, 63, 94, 0.35)';
    c.beginPath();
    c.ellipse(-r * 0.48, r * 0.25, r * 0.22, r * 0.13, 0, 0, Math.PI * 2);
    c.ellipse(r * 0.58, r * 0.25, r * 0.2, r * 0.12, 0, 0, Math.PI * 2);
    c.fill();

    // Eyes
    if (laughing) {
      // Happy squinting mocking ^ ^ eyes
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(2, r * 0.15);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-r * 0.44, -r * 0.08);
      c.quadraticCurveTo(-r * 0.24, -r * 0.28, -r * 0.04, -r * 0.08);
      c.moveTo(r * 0.16, -r * 0.08);
      c.quadraticCurveTo(r * 0.36, -r * 0.28, r * 0.56, -r * 0.08);
      c.stroke();
    } else {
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
    }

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
    } else if (!laughing) {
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

    if (laughing) {
      // Wide open laughing mouth with pink tongue
      c.fillStyle = '#881337';
      c.strokeStyle = '#4c0519';
      c.lineWidth = Math.max(1.2, r * 0.08);
      c.beginPath();
      c.arc(r * 0.08, r * 0.44, r * 0.26, 0, Math.PI);
      c.closePath();
      c.fill();
      c.stroke();

      c.fillStyle = '#fb7185';
      c.beginPath();
      c.ellipse(r * 0.08, r * 0.6, r * 0.14, r * 0.08, 0, 0, Math.PI * 2);
      c.fill();
    } else if (scared) {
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
    // Only show Dragon Airspace Boundary & Flying Dragon on Level 2+ while Dragon is alive!
    if (dragon.alive) {
      const dangerY = getLightningCeilingY();
      ctx.strokeStyle = 'rgba(251, 146, 60, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, dangerY);
      ctx.lineTo(W, dangerY);
      ctx.stroke();

      ctx.fillStyle = 'rgba(254, 215, 170, 0.85)';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('🐉 飛龍領空（可射落飛龍，或勿飛過界線！）', 16, dangerY - 6);

      drawFlyingDragon();
    } else if (dragonFireBeams.length > 0) {
      drawFlyingDragon();
    }

    for (const g of gates) {
      ctx.save();
      ctx.translate(g.x, g.y);

      const pulse = 0.75 + 0.25 * Math.sin(elapsed * 5);

      // Fast outer golden glow (no shadowBlur for 60fps mobile performance)
      ctx.strokeStyle = `rgba(250, 204, 21, ${0.28 + g.flash * 0.4})`;
      ctx.lineWidth = 8;
      ctx.strokeRect(-g.w / 2, -g.h / 2, g.w, g.h);

      // Energy field
      ctx.fillStyle = `rgba(253, 224, 71, ${0.42 + g.flash * 0.4})`;
      ctx.fillRect(-g.w / 2, -g.h / 2, g.w, g.h);

      // Frame posts
      ctx.strokeStyle = g.flash > 0.1 ? '#ffffff' : `rgba(254, 240, 138, ${pulse})`;
      ctx.lineWidth = 3;
      ctx.strokeRect(-g.w / 2, -g.h / 2, g.w, g.h);

      // Top & bottom emitter caps
      ctx.fillStyle = '#ca8a04';
      ctx.fillRect(-g.w / 2 - 4, -g.h / 2 - 6, g.w + 8, 8);
      ctx.fillRect(-g.w / 2 - 4, g.h / 2 - 2, g.w + 8, 8);

      // Multiplier label badge (wide enough for x100)
      const badgeW = g.multiplier >= 100 ? 58 : 48;
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.roundRect(-badgeW / 2, -14, badgeW, 28, 8);
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#fde047';
      ctx.font = '900 15px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`x${g.multiplier}`, 0, 1);

      ctx.restore();
    }
  }

  // Draw lightweight animated Sky Flying Dragon & its fire-breath beams
  function drawFlyingDragon() {
    // Fire beams / missiles from dragon mouth to intercepted bullets
    for (const b of dragonFireBeams) {
      const alpha = Math.max(0, b.life / b.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      // Glowing fireball head at impact point
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(b.x2, b.y2, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (!dragon.alive) return;

    ctx.save();
    ctx.translate(dragon.x, dragon.y);

    // Mini Dragon HP bar above its head
    const hpRatio = Math.max(0, dragon.hp / dragon.maxHp);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
    ctx.fillRect(-22, -30, 44, 6);
    ctx.fillStyle = '#f97316';
    ctx.fillRect(-21, -29, 42 * hpRatio, 4);

    if (dragon.facing < 0) ctx.scale(-1, 1);

    const flap = Math.sin(elapsed * 9) * 14;
    const bodyColor = dragon.hitFlash > 0.1 ? '#ffffff' : '#dc2626';

    // Back wing
    ctx.fillStyle = '#7f1d1d';
    ctx.beginPath();
    ctx.moveTo(-4, -2);
    ctx.lineTo(-22, -18 - flap);
    ctx.lineTo(-28, -4 - flap * 0.5);
    ctx.lineTo(-10, 4);
    ctx.closePath();
    ctx.fill();

    // Tail with spiky tip
    ctx.strokeStyle = '#b91c1c';
    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-14, 3);
    ctx.quadraticCurveTo(-28, 6 + Math.sin(elapsed * 7) * 4, -38, -2);
    ctx.stroke();

    // Dragon body
    ctx.fillStyle = bodyColor;
    ctx.beginPath();
    ctx.ellipse(0, 2, 18, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Golden belly scales
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.ellipse(2, 6, 12, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Front flapping wing
    ctx.fillStyle = '#991b1b';
    ctx.beginPath();
    ctx.moveTo(0, -1);
    ctx.lineTo(-12, -22 + flap);
    ctx.lineTo(8, -14 + flap * 0.6);
    ctx.lineTo(6, 2);
    ctx.closePath();
    ctx.fill();

    // Neck & head
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.ellipse(20, -4, 10, 7, -0.15, 0, Math.PI * 2);
    ctx.fill();

    // Golden horns
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(15, -9);
    ctx.lineTo(10, -17);
    ctx.lineTo(19, -10);
    ctx.closePath();
    ctx.fill();

    // Glowing fierce yellow eye
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(22, -6, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(23, -6, 1.2, 0, Math.PI * 2);
    ctx.fill();

    // Open fiery mouth when shooting down a pig!
    if (dragon.attackTimer > 0) {
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(29, -2, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawAimPreview() {
    if (gameState !== 'playing') return;
    const dpadActive = dpadState.up || dpadState.down || dpadState.left || dpadState.right;
    const isPlayerAimTurn = turnBasedMode && turn === 'player' && turnPhase === 'aiming';
    if (!isDragging && !dpadActive && !isPlayerAimTurn) return;

    const start = getCannonWorldPos(playerCastle);
    const vx = Math.cos(aimAngle) * aimPower;
    const vy = Math.sin(aimAngle) * aimPower;

    ctx.save();
    for (let i = 1; i <= 28; i++) {
      const t = i * 0.055;
      const px = start.x + vx * t;
      const py = start.y + vy * t + 0.5 * GRAVITY * t * t;
      if (py > getTerrainY(px)) break;

      const alpha = Math.max(0.25, 1 - i / 30);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
      ctx.strokeStyle = `rgba(15, 23, 42, ${alpha * 0.7})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2.6, 5.2 - i * 0.08), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  function getCachedPigSprite(isPlayer, mood = 'normal') {
    const key = `${isPlayer ? 'p' : 'e'}_${mood}`;
    if (spriteCache[key]) return spriteCache[key];

    const size = 72;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    drawAngryPig(octx, size / 2, size / 2, 22, {
      facing: 1,
      bandColor: isPlayer ? '#2563eb' : '#dc2626',
      showBand: true,
      scared: mood === 'scared',
      laughing: mood === 'laugh',
      avatarImg: isPlayer ? customAvatars.player : customAvatars.enemy
    });
    spriteCache[key] = off;
    return off;
  }

  function drawCachedPig(c, x, y, r, isPlayer, facing, mood = 'normal') {
    const sprite = getCachedPigSprite(isPlayer, mood);
    const drawSize = r * 3.2;
    c.save();
    const jitterX = mood === 'scared' ? (Math.random() - 0.5) * 2.2 : 0;
    const jitterY = mood === 'scared'
      ? (Math.random() - 0.5) * 2.2
      : mood === 'laugh' ? -Math.abs(Math.sin(elapsed * 18)) * 4.5 : 0;
    c.translate(x + jitterX, y + jitterY);
    if (mood === 'laugh') c.rotate(Math.sin(elapsed * 14) * 0.12);
    if (facing < 0) c.scale(-1, 1);
    c.drawImage(sprite, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
    c.restore();
  }

  function drawProjectiles() {
    const many = projectiles.length > 18;
    const pSprite = getCachedPigSprite(true);
    const eSprite = getCachedPigSprite(false);

    for (const p of projectiles) {
      const facing = p.vx >= 0 ? 1 : -1;
      const tilt = Math.max(-0.45, Math.min(0.45, Math.atan2(p.vy, Math.abs(p.vx)) * facing));
      const r = many ? p.radius * 1.7 : p.radius * 2.15;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(tilt);

      // Fiery rocket aura behind the charging angry pig
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.moveTo(-facing * r * 0.55, -r * 0.5);
      ctx.lineTo(-facing * r * 1.95, 0);
      ctx.lineTo(-facing * r * 0.55, r * 0.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(-facing * r * 0.45, -r * 0.28);
      ctx.lineTo(-facing * r * 1.4, 0);
      ctx.lineTo(-facing * r * 0.45, r * 0.28);
      ctx.closePath();
      ctx.fill();

      // Blit cached angry pig sprite (10x faster on mobile than redrawing 25 paths!)
      const drawSize = r * 3.1;
      if (facing < 0) ctx.scale(-1, 1);
      ctx.drawImage(p.fromPlayer ? pSprite : eSprite, -drawSize / 2, -drawSize / 2, drawSize, drawSize);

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

    // Apply cinematic camera transform to world elements
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);

    drawTerrain();
    drawGates();
    drawCastle(playerCastle);
    drawCastle(enemyCastle);
    if (heroPigActive) {
      drawAngryPig(ctx, heroPigX, heroPigY, 16, {
        facing: 1,
        bandColor: '#2563eb',
        showBand: true,
        scared: false,
        laughing: princessRescued,
        avatarImg: customAvatars.player
      });
    }
    drawAimPreview();
    drawProjectiles();
    drawParticles();
    drawFloatingTexts();

    ctx.restore();
    ctx.restore();
  }

  // Main loop (pauses cleanly when tab is hidden to save CPU/battery)
  let lastTime = performance.now();
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) {
      lastTime = now;
      return;
    }
    const dt = Math.min(0.04, (now - lastTime) / 1000);
    lastTime = now;

    update(dt);
    render();
  }

  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('orientationchange', () => setTimeout(resizeCanvas, 120));
  document.addEventListener('fullscreenchange', () => setTimeout(resizeCanvas, 120));
  startLevel(1);
  requestAnimationFrame(loop);
})();
