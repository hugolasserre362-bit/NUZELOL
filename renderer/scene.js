/* NuzLoL – scène pixel art de l'ascension. */
const Scene = (() => {
  const PX = 4;
  const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER'];
  const TIER_FR = { IRON: 'Fer', BRONZE: 'Bronze', SILVER: 'Argent', GOLD: 'Or', PLATINUM: 'Platine', EMERALD: 'Émeraude', DIAMOND: 'Diamant', MASTER: 'Maître' };
  const TIER_COL = { IRON: '#7b7378', BRONZE: '#b06a3b', SILVER: '#aeb8c4', GOLD: '#e0b04a', PLATINUM: '#4fc0b0', EMERALD: '#34c27a', DIAMOND: '#7895f5', MASTER: '#b863de' };
  const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];

  let root, cv, ctx, ov, W = 0, H = 0, still = null, tick = 0;
  let data = { alt: 0, team: [], label: '', ranked: false };
  let stars = [], corners = [], apex = [0, 0];

  const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

  function el() {
    if (root) return root;
    root = document.createElement('div'); root.className = 'scene';
    cv = document.createElement('canvas'); ctx = cv.getContext('2d');
    ov = document.createElement('div'); ov.className = 'scene-ov';
    root.append(cv, ov);
    new ResizeObserver(() => resize()).observe(root);
    setInterval(frame, 160);
    return root;
  }

  function resize() {
    const w = root.clientWidth;
    if (!w) return;
    const nW = Math.floor(w / PX);
    if (nW === W) return;
    W = nW; H = Math.round(W * 0.40);
    cv.width = W; cv.height = H;
    cv.style.width = W * PX + 'px'; cv.style.height = H * PX + 'px';
    root.style.height = H * PX + 'px';
    ov.style.width = W * PX + 'px'; ov.style.height = H * PX + 'px';
    build(); layout();
  }

  /* ---------- géométrie : un virage par palier ---------- */
  function computeCorners() {
    apex = [Math.round(W / 2), Math.round(H * 0.36)];
    const bottom = H * 0.92, top = apex[1] + 7;
    corners = [];
    for (let i = 0; i < 8; i++) {
      const y = Math.round(bottom - (i / 8) * (bottom - top));
      const hw = (y - apex[1]) / (H - apex[1]) * (W * 0.40);
      corners.push([Math.round(W / 2 + (i % 2 ? 1 : -1) * hw * 0.62), y]);
    }
    corners.push([apex[0], apex[1] + 3]);
  }
  function posAt(alt) {
    alt = Math.max(0, alt);
    const seg = Math.min(7, Math.floor(alt / 400));
    const f = Math.min(1, (alt - seg * 400) / 400);
    const a = corners[seg], b = corners[seg + 1];
    return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, dir: Math.sign(b[0] - a[0]) || 1 };
  }

  function ridge(r, n, base, amp, rough) {
    const pts = new Array(n);
    pts[0] = base + (r() - .5) * amp; pts[n - 1] = base + (r() - .5) * amp;
    (function sub(a, b, A) {
      if (b - a < 2) return;
      const m = (a + b) >> 1;
      pts[m] = (pts[a] + pts[b]) / 2 + (r() - .5) * A;
      sub(a, m, A * rough); sub(m, b, A * rough);
    })(0, n - 1, amp);
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (pts[i] !== undefined) { k = i; continue; }
      let j = i; while (pts[j] === undefined) j++;
      pts[i] = pts[k] + (pts[j] - pts[k]) * (i - k) / (j - k);
    }
    return pts;
  }

  /* ---------- couche fixe ---------- */
  function build() {
    if (!W) return;
    computeCorners();
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const img = g.createImageData(W, H), px = img.data;
    const skyMask = new Uint8Array(W * H);
    const put = (x, y, col, isSky) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = 255; skyMask[y * W + x] = isSky ? 1 : 0; };

    // Ciel tramé
    const sky = ['#040714', '#08102a', '#0f1c44', '#1c2c5e', '#2f3b72', '#4a4a80'].map(hex);
    for (let y = 0; y < H; y++) {
      const v = Math.pow(y / H, 1.1) * (sky.length - 1), lo = Math.floor(v), f = v - lo;
      for (let x = 0; x < W; x++) put(x, y, sky[Math.min(sky.length - 1, lo + (f * 16 > BAYER[y & 3][x & 3] ? 1 : 0))], true);
    }
    // Montagnes lointaines (une seule couche, discrète)
    const far = ridge(rng(7), W, H * 0.62, H * 0.3, 0.55);
    const cF = hex('#141c42'), cFb = hex('#1b2550');
    for (let x = 0; x < W; x++) for (let y = Math.max(0, far[x] | 0); y < H; y++) put(x, y, (y - far[x] < 2 && ((x + y) & 1)) ? cFb : cF);

    // Pic principal
    const rr = rng(99);
    const lit = ['#262c52', '#323a68', '#414c84', '#56619e'].map(hex), shade = ['#1a1736', '#221e44', '#2b2650'].map(hex);
    const jagL = [], jagR = [];
    for (let y = 0; y < H; y++) { jagL[y] = (rr() - .5) * 2.4 + Math.sin(y * .4) * 1.2; jagR[y] = (rr() - .5) * 2.4 + Math.sin(y * .33 + 2) * 1.2; }
    const halfBase = W * 0.46;
    for (let y = apex[1]; y < H; y++) {
      const t = (y - apex[1]) / (H - apex[1]);
      const xl = apex[0] - halfBase * t + jagL[y], xr = apex[0] + halfBase * t + jagR[y];
      const mid = apex[0] + (y - apex[1]) * 0.35;
      for (let x = Math.max(0, xl | 0); x <= Math.min(W - 1, xr); x++) {
        const b = BAYER[y & 3][x & 3] / 16 - .5;
        let col;
        if (x < mid) col = lit[Math.max(0, Math.min(3, Math.floor((1 - (mid - x) / Math.max(1, mid - xl)) * 2.4 + (1 - t) * 1.1 + b)))];
        else col = shade[Math.max(0, Math.min(2, Math.floor((1 - t) * 2 + b)))];
        if (x - xl < 1.2) col = hex('#6c78b4');
        put(x, y, col);
      }
    }
    // Sommet incandescent
    const lava = ['#4a1220', '#8e2428', '#d24a2a', '#ffb057'].map(hex);
    const lh = H * 0.12;
    for (let y = apex[1]; y < apex[1] + lh; y++) {
      const t = (y - apex[1]) / lh, half = (y - apex[1]) * (halfBase / (H - apex[1]));
      for (let x = Math.round(apex[0] - half); x <= apex[0] + half; x++) {
        const d = Math.abs(x - apex[0]) / Math.max(1, half) * .45 + t;
        if (d < .95 - BAYER[y & 3][x & 3] / 40) put(x, y, lava[Math.max(0, Math.min(3, Math.floor((1 - d) * 4 + BAYER[y & 3][x & 3] / 16 - .6)))]);
      }
    }
    // Sol
    const fg = ridge(rng(5), W, H * 0.965, H * 0.03, .6);
    for (let x = 0; x < W; x++) for (let y = fg[x] | 0; y < H; y++) put(x, y, y - fg[x] < 1 ? hex('#221a30') : hex('#0d0a16'));
    g.putImageData(img, 0, 0);

    // Sentier en zigzag
    const sand = '#e3c78f', sandD = '#7a5c34';
    for (let i = 0; i < corners.length - 1; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[i + 1];
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let s = 0; s <= n; s++) {
        const x = Math.round(x0 + (x1 - x0) * s / n), y = Math.round(y0 + (y1 - y0) * s / n);
        g.fillStyle = sandD; g.fillRect(x, y + 1, 1, 1);
        g.fillStyle = sand; g.fillRect(x, y, 1, 1);
      }
    }
    // Drapeaux de palier
    for (let i = 0; i < 8; i++) {
      const [x, y] = corners[i];
      const reached = data.ranked && data.alt >= i * 400;
      const col = reached ? TIER_COL[TIERS[i]] : '#3b3f52';
      g.fillStyle = '#1a120a'; g.fillRect(x, y - 9, 1, 9);
      g.fillStyle = col; g.fillRect(x + 1, y - 9, 5, 4);
      g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(x + 1, y - 6, 5, 1);
      g.fillStyle = '#e3c78f'; g.fillRect(x, y - 10, 1, 1);
    }

    // Étoiles (animées), uniquement sur le ciel
    const r = rng(1337);
    stars = [];
    for (let i = 0; i < W * H / 160; i++) {
      const x = r() * W | 0, y = r() * H * 0.7 | 0;
      if (!skyMask[y * W + x] || !skyMask[Math.min(H - 1, y + 2) * W + x]) continue;
      stars.push({ x, y, ph: r() * 6.28, sp: .4 + r() * 1.2, big: r() < .06 });
    }
    still = c;
  }

  /* ---------- coupe ---------- */
  function rect(g, x, y, w, h, col) { g.fillStyle = col; g.fillRect(x, y, w, h); }
  function drawCup(g, t) {
    const R = Math.max(9, Math.round(H * 0.10));
    const cx = apex[0], stemH = Math.round(R * 0.6), cy = apex[1] - stemH - R + 2;
    for (let y = -R - 5; y <= R + 5; y++) for (let x = -R - 5; x <= R + 5; x++) {
      const d = Math.hypot(x, y);
      if (d > R && d < R + 5 && (BAYER[(y + 64) & 3][(x + 64) & 3] / 16) < (1 - (d - R) / 5) * .45) rect(g, cx + x, cy + y, 1, 1, 'rgba(140,190,255,.3)');
    }
    for (let y = 0; y < stemH; y++) { const w = 1 + Math.round(y / stemH * 2); rect(g, cx - w, cy + R - 1 + y, w * 2, 1, y % 3 ? '#8a8098' : '#c9c0d6'); }
    rect(g, cx - 4, apex[1] - 1, 8, 2, '#c8aa6e');
    const pal = ['#24203a', '#3d3858', '#625b80', '#9a92b4', '#d8d0e8', '#ffffff'];
    const cutY = -Math.round(R * 0.42);
    for (let y = cutY; y <= R; y++) for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, y) / R;
      if (d > 1) continue;
      const nz = Math.sqrt(1 - d * d);
      let l = (x / R * -.45 + y / R * -.55 + nz * .7);
      l = Math.max(0, l) * 4.2 + (BAYER[(y + 64) & 3][(x + 64) & 3] / 16 - .5) * .9;
      let col = pal[Math.max(0, Math.min(pal.length - 1, Math.floor(l)))];
      if (d > .93) col = '#1a1628';
      const sw = Math.sin(x * .55 + Math.cos(y * .4) * 2.2) + Math.cos(y * .5 - x * .2);
      if (d < .9 && Math.abs(sw) < .12) col = '#2c2744';
      rect(g, cx + x, cy + y, 1, 1, col);
    }
    const a = Math.sqrt(R * R - cutY * cutY), b = Math.max(2, Math.round(R * 0.22));
    for (let x = -Math.floor(a); x <= Math.floor(a); x++) {
      const yy = Math.round(b * Math.sqrt(Math.max(0, 1 - (x / a) ** 2)));
      rect(g, cx + x, cy + cutY - yy, 1, yy * 2 + 1, '#0e0a1a');
      rect(g, cx + x, cy + cutY - yy, 1, 1, Math.abs(x) < a * .6 ? '#f4eefa' : '#b9b0c4');
      rect(g, cx + x, cy + cutY + yy, 1, 1, '#d8d0e8');
    }
    rect(g, cx - Math.round(a * .4), cy + cutY, Math.round(a * .5), 1, '#c8aa6e');
    const pulse = .6 + .4 * Math.sin(t * .5);
    for (const [ox, oy] of [[-R * .55, R * .05], [R * .5, -R * .1]]) {
      const x = Math.round(cx + ox), y = Math.round(cy + oy);
      rect(g, x - 1, y - 1, 3, 3, `rgba(170,225,255,${.55 * pulse})`);
      rect(g, x - 2, y, 5, 1, `rgba(170,225,255,${.4 * pulse})`); rect(g, x, y - 2, 1, 5, `rgba(170,225,255,${.4 * pulse})`);
      rect(g, x, y, 1, 1, '#ffffff');
    }
  }

  function frame() {
    if (!still || !root.isConnected) return;
    tick++;
    ctx.drawImage(still, 0, 0);
    for (const s of stars) {
      const v = (Math.sin(tick * .22 * s.sp + s.ph) + 1) / 2;
      if (v < .3) continue;
      ctx.fillStyle = `rgba(255,244,220,${.25 + v * .6})`;
      ctx.fillRect(s.x, s.y, 1, 1);
      if (s.big && v > .75) { ctx.fillStyle = 'rgba(255,240,210,.4)'; ctx.fillRect(s.x - 1, s.y, 3, 1); ctx.fillRect(s.x, s.y - 1, 1, 3); }
    }
    const p = .5 + .5 * Math.sin(tick * .3);
    ctx.fillStyle = `rgba(255,120,60,${.12 + .12 * p})`;
    ctx.fillRect(apex[0] - 3, apex[1] - 1, 7, 3);
    drawCup(ctx, tick);
  }

  /* ---------- calque HTML : paliers + équipe ---------- */
  function layout() {
    if (!W || !ov) return;
    ov.innerHTML = '';
    const curTier = data.ranked ? Math.min(7, Math.floor(data.alt / 400)) : -1;
    for (let i = 0; i < 8; i++) {
      const [x, y] = corners[i];
      const left = i % 2 === 0;
      const reached = data.ranked && data.alt >= i * 400;
      const l = document.createElement('div');
      l.className = 'tier-chip' + (left ? ' left' : '') + (reached ? ' on' : '') + (i === curTier ? ' cur' : '');
      l.style.left = (x + (left ? -4 : 8)) * PX + 'px';
      l.style.top = (y - 6) * PX + 'px';
      l.innerHTML = `<i style="${reached ? `background:${TIER_COL[TIERS[i]]};box-shadow:0 0 8px ${TIER_COL[TIERS[i]]}` : ''}"></i>${TIER_FR[TIERS[i]]}<small>${i * 400} m</small>`;
      ov.appendChild(l);
    }
    const cup = document.createElement('div');
    cup.className = 'tier-chip cup';
    cup.innerHTML = 'Grand Maître · Challenger';
    ov.appendChild(cup);

    // Le joueur : son icône de profil, posée sur le sentier à son altitude
    const p = posAt(data.alt);
    const pin = document.createElement('div');
    pin.className = 'pin';
    pin.style.left = p.x * PX + 'px'; pin.style.top = p.y * PX + 'px';
    pin.innerHTML = `<div class="pin-ico">${data.avatar ? `<img src="${data.avatar}">` : '<span></span>'}</div><i></i>`;
    ov.appendChild(pin);
    const b = document.createElement('div');
    b.className = 'here';
    b.style.left = p.x * PX + 'px'; b.style.top = (p.y * PX - 86) + 'px';
    b.innerHTML = `<small>${data.who || 'Vous êtes ici'}</small>${data.label}`;
    ov.appendChild(b);
  }

  let lastKey = '';
  return {
    el,
    update(d) {
      const key = JSON.stringify(d);
      if (key === lastKey) return;
      const altChanged = !lastKey || d.alt !== data.alt || d.ranked !== data.ranked;
      lastKey = key;
      data = d;
      if (altChanged) build();
      layout();
    }
  };
})();
