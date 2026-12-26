// Dotted contours fade out behind the form.
const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#f4f2ee";
  for (let x = 0; x <= w; x += 9) {
    const t = x / w;
    const fade = Math.max(0, 1 - Math.min(t, 1 - t) * 2.7);
    for (let i = -26; i <= 26; i++) {
      const angle = 7 * t - 0.55 + i * .045;
      const y = h * (.51 + .18 * Math.sin(angle)) + i * 9;
      ctx.globalAlpha = .35 * fade * (1 - Math.abs(i) / 27);
      ctx.beginPath();
      ctx.arc(x, y, 1.1, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
}
new ResizeObserver(draw).observe(canvas);
